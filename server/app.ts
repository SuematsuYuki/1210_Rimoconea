import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import express, { type ErrorRequestHandler, type RequestHandler, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import QRCode from 'qrcode';
import { Server } from 'socket.io';
import { z } from 'zod';
import { choices, lifelineKinds, maxQuestionImageBytes } from '../shared/game.js';
import { hostAuth, playerToken } from './auth.js';
import { participantUrl, type Config } from './config.js';
import { openDatabase } from './db.js';
import { GameService, HttpError } from './game.js';
import { readBgmAudio, readBgmInfo, uploadBgm } from './bgm.js';
import { questionsSchema } from '../shared/questions.js';
import { readQuestionImage, storeQuestionImage } from './questions.js';

const uuid = z.uuid();
const safeText = (max: number) => z.string().trim().normalize('NFC').min(1).max(max)
  .refine((value) => !/[\p{Cc}\u202A-\u202E\u2066-\u2069]/u.test(value));
const joinInput = z.strictObject({ gameId: uuid, nickname: safeText(24) });
const answerInput = z.strictObject({ gameId: uuid, questionId: uuid, choice: z.enum(choices) });
const questionTarget = z.enum(['current', 'final']);
const questionInput = z.strictObject({
  gameId: uuid, version: z.number().int().min(0), target: questionTarget, questions: questionsSchema,
});
const stageInput = z.strictObject({
  gameId: uuid, revision: z.number().int().min(0), action: z.enum(['reset', 'final', 'individual']),
  finalistId: uuid.optional(),
}).refine(({ action, finalistId }) => finalistId === undefined || action === 'final');
const lifelineInput = z.strictObject({
  gameId: uuid, revision: z.number().int().min(0), kind: z.enum([...lifelineKinds, 'closeAudience']),
  hint: safeText(140).optional(),
}).refine(({ kind, hint }) => (kind === 'hint') === (hint !== undefined));
const actionInput = z.strictObject({
  gameId: uuid,
  revision: z.number().int().min(0),
  action: z.enum(['start', 'open', 'close', 'reveal', 'next', 'finish', 'new']),
  name: safeText(80).optional(),
});
const passwordInput = z.strictObject({ password: z.string().min(1).max(200) });
const soundInput = z.strictObject({
  gameId: uuid,
  revision: z.number().int().min(0),
  bgm: z.boolean().optional(),
  volume: z.number().int().min(0).max(100).optional(),
  heartbeat: z.boolean().optional(),
}).refine(({ bgm, volume, heartbeat }) => bgm !== undefined || volume !== undefined || heartbeat !== undefined);
const jsonErrors = { message: { error: '操作が多すぎます。時間をおいて再試行してください。' } };

export async function createQuizServer(config: Config) {
  const db = await openDatabase(config);
  const game = new GameService(db, config);
  try {
    await game.initialize();
  } catch (error) {
    await db.close();
    throw error;
  }
  const auth = hostAuth(config);
  const app = express();
  const server = createServer(app);
  const originAllowed = (origin: string | undefined, host: string | undefined) =>
    !origin || origin === (config.production ? config.publicOrigin : `http://${host}`) ||
    (!config.production && origin === config.publicOrigin);
  const io = new Server(server, {
    maxHttpBufferSize: 2048,
    allowRequest: (req, callback) => callback(null, originAllowed(req.headers.origin, req.headers.host)),
  });
  io.on('connection', (socket) => {
    socket.onAny(() => {
      socket.emit('protocol-error', 'この操作はサポートされていません。');
      socket.disconnect(true);
    });
  });
  let notification: NodeJS.Timeout | undefined;
  const changed = () => {
    notification ??= setTimeout(() => {
      notification = undefined;
      io.emit('changed');
    }, 80);
  };
  let url = '';
  let qr: Buffer;

  if (config.RENDER) app.set('trust proxy', 1);
  app.use(helmet({
    strictTransportSecurity: config.production ? undefined : false,
    contentSecurityPolicy: {
      directives: { 'upgrade-insecure-requests': config.production ? [] : null, 'img-src': ["'self'"] },
    },
  }));
  app.get('/health', async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const result = await db.query('SELECT 1 FROM rimoconea.current_game WHERE singleton AND game_id IS NOT NULL');
      if (result.rows.length !== 1) throw new Error('Current game unavailable');
      res.json({ status: 'ok' });
    } catch {
      res.status(503).json({ status: 'unavailable' });
    }
  });
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!['GET', 'HEAD'].includes(req.method) && !originAllowed(req.get('origin'), req.get('host'))) {
      throw new HttpError(403, 'この接続元からは操作できません。');
    }
    next();
  });
  const requireHost: RequestHandler = (req, _res, next) => {
    if (!auth.authorized(req)) throw new HttpError(401, '司会者としてログインしてください。');
    next();
  };
  app.use('/api/host/questions', requireHost, express.json({ limit: '1500kb' }));
  app.use('/api', express.json({ limit: '4kb' }));
  app.get('/api/public/config', (_req, res) => res.json({ joinUrl: url }));
  app.get('/api/public/qr.png', (_req, res) => res.type('png').send(qr));
  async function sendQuestionImage(id: string, res: Response, published = false) {
    const image = await readQuestionImage(db, id);
    if (!image) throw new HttpError(404, '画像が見つかりません。');
    if (published) res.set('Cache-Control', 'private, max-age=3600');
    res.type(image.content_type).send(Buffer.from(image.data));
  }
  app.get('/api/question-images/:id', async (req, res) => {
    const id = uuid.parse(req.params.id);
    const { game: { question } } = await game.snapshot();
    if (!Object.values(question?.images ?? {}).some((image) => image.id === id)) {
      throw new HttpError(404, '画像が見つかりません。');
    }
    await sendQuestionImage(id, res, true);
  });
  app.get('/api/state', async (req, res) => res.json(await game.snapshot(playerToken(req))));
  app.use('/api/player', rateLimit({ windowMs: 60_000, limit: 1200, ...jsonErrors }));
  app.post('/api/player/join', async (req, res) => {
    const data = joinInput.parse(req.body);
    const token = playerToken(req);
    if (!token) throw new HttpError(400, '参加者の識別情報が無効です。');
    const player = await game.join(data.gameId, data.nickname, token);
    changed();
    res.json(player);
  });
  app.post('/api/player/answer', async (req, res) => {
    const input = answerInput.parse(req.body);
    const token = playerToken(req);
    if (!token) throw new HttpError(401, '参加登録を確認してください。');
    const answer = await game.answer(input, { token });
    changed();
    res.json(answer);
  });
  app.post('/api/player/vote', async (req, res) => {
    const input = answerInput.parse(req.body);
    const token = playerToken(req);
    if (!token) throw new HttpError(401, '参加登録を確認してください。');
    const vote = await game.audienceVote(input, token);
    changed();
    res.json(vote);
  });
  app.post('/api/host/login', rateLimit({ windowMs: 60_000, limit: 10, ...jsonErrors }), (req, res) => {
    if (!auth.verifyPassword(passwordInput.parse(req.body).password)) throw new HttpError(401, 'パスワードが違います。');
    auth.login(res);
    res.json({ ok: true });
  });
  app.post('/api/host/logout', (_req, res) => {
    auth.logout(res);
    res.json({ ok: true });
  });
  app.get('/api/host/state', requireHost, async (_req, res) => res.json(await game.snapshot(undefined, true)));
  app.get('/api/host/questions', async (req, res) => {
    res.json(await game.editQuestions(questionTarget.parse(req.query.target)));
  });
  app.get('/api/host/questions/history', async (req, res) => {
    res.json(await game.questionHistory(questionTarget.parse(req.query.target)));
  });
  app.get('/api/host/questions/history/:id', async (req, res) => {
    const target = questionTarget.parse(req.query.target);
    const kind = z.enum(['game', 'backup']).parse(req.query.kind);
    res.json(await game.questionHistory(target, { kind, id: uuid.parse(req.params.id) }));
  });
  app.post('/api/host/questions', async (req, res) => {
    const result = await game.saveQuestions(questionInput.parse(req.body));
    changed();
    res.json(result);
  });
  app.post('/api/host/questions/images', express.raw({ type: 'application/octet-stream', limit: maxQuestionImageBytes }), async (req, res) => {
    const image = await storeQuestionImage(db, req.body);
    if (!image) throw new HttpError(400, 'JPEG・PNG・WebP・GIFの画像を選んでください。');
    res.json(image);
  });
  app.get('/api/host/questions/images/:id', async (req, res) => {
    await sendQuestionImage(uuid.parse(req.params.id), res);
  });
  app.post('/api/host/stage', requireHost, async (req, res) => {
    await game.changeStage(stageInput.parse(req.body));
    changed();
    res.json({ ok: true });
  });
  app.post('/api/host/answer', requireHost, async (req, res) => {
    const answer = await game.answer(answerInput.parse(req.body), { host: true });
    changed();
    res.json(answer);
  });
  app.get('/api/host/bgm', requireHost, async (_req, res) => res.json(await readBgmInfo(db)));
  app.get('/api/host/bgm/:id', requireHost, async (req, res) => {
    const track = await readBgmAudio(db, uuid.parse(req.params.id));
    res.type(track.type).send(track.body);
  });
  app.post('/api/host/bgm', requireHost, express.raw({ type: 'application/octet-stream', limit: '12mb' }), async (req, res) => {
    let name: string;
    try {
      name = decodeURIComponent(req.get('x-bgm-name') ?? '');
    } catch {
      throw new HttpError(400, '音源のファイル名を確認してください。');
    }
    res.json(await uploadBgm(db, safeText(140).parse(name), req.body));
  });
  app.post('/api/host/bgm/remove', requireHost, async (_req, res) => {
    await db.query('DELETE FROM rimoconea.bgm_track WHERE singleton');
    res.json({ ok: true });
  });
  app.post('/api/host/action', requireHost, async (req, res) => {
    const data = actionInput.parse(req.body);
    await game.act(data);
    console.info('game_action', { gameId: data.gameId, action: data.action, revision: data.revision });
    changed();
    res.json({ ok: true });
  });
  app.post('/api/host/sound', requireHost, async (req, res) => {
    const { gameId, revision, ...sound } = soundInput.parse(req.body);
    await game.setSound(gameId, revision, sound);
    changed();
    res.json({ ok: true });
  });
  app.post('/api/host/speed-bonus', requireHost, async (req, res) => {
    const { gameId, revision, enabled } = z.strictObject({
      gameId: uuid, revision: z.number().int().min(0), enabled: z.boolean(),
    }).parse(req.body);
    await game.setSpeedBonus(gameId, revision, enabled);
    changed();
    res.json({ ok: true });
  });
  app.post('/api/host/lifeline', requireHost, async (req, res) => {
    await game.useLifeline(lifelineInput.parse(req.body));
    changed();
    res.json({ ok: true });
  });
  app.get('/api/host/games/:id/answers.csv', requireHost, async (req, res) => {
    const gameId = uuid.parse(req.params.id);
    const csv = await game.csv(gameId);
    res.attachment(`rimoconea-${gameId}.csv`).type('text/csv; charset=utf-8').send(csv);
  });
  app.use('/api', (_req, res) => res.status(404).json({ error: '操作が見つかりません。' }));

  const assets = fileURLToPath(new URL('../client/assets/', import.meta.url));
  const index = fileURLToPath(new URL('../client/index.html', import.meta.url));
  app.use('/assets', express.static(assets, { immutable: true, maxAge: '1y' }));
  app.get(['/', '/host', '/screen'], (_req, res) => res.set('Cache-Control', 'no-cache').sendFile(index));

  const errors: ErrorRequestHandler = (error, req, res, next) => {
    if (res.headersSent) { next(error); return; }
    if (error instanceof HttpError) {
      res.status(error.status).json({ error: error.message });
    } else if (error instanceof z.ZodError || error.status === 400 || error.status === 413) {
      res.status(error.status === 413 ? 413 : 400).json({ error: '入力内容を確認してください。' });
    } else {
      console.error('request_error', { method: req.method, path: req.route?.path, code: error.code ?? error.name });
      res.status(503).json({ error: '現在処理できません。少し待ってから再試行してください。' });
    }
  };
  app.use(errors);

  let maintenanceTimer: NodeJS.Timeout | undefined;
  let maintenance: Promise<void> | undefined;
  let closing = false;
  function scheduleMaintenance(delay: number) {
    if (closing || !config.GAME_HISTORY_RETENTION_DAYS) return;
    maintenanceTimer = setTimeout(() => {
      maintenance = game.pruneGameHistory().then((count) => {
        if (count) console.info('game_history_pruned', { count });
      }).catch((error) => {
        console.error('game_history_prune_failed', { code: error.code ?? error.name });
      }).finally(() => scheduleMaintenance(24 * 60 * 60 * 1000));
    }, delay);
    maintenanceTimer.unref();
  }

  return {
    async listen() {
      url = participantUrl(config, config.PORT || 3000);
      qr = await QRCode.toBuffer(url, { margin: 4, width: 420, errorCorrectionLevel: 'M' });
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(config.PORT, config.bind, () => {
          server.off('error', reject);
          resolve();
        });
      });
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('TCP port unavailable');
      if (!config.PORT && !config.publicOrigin) {
        url = participantUrl(config, address.port);
        qr = await QRCode.toBuffer(url, { margin: 4, width: 420, errorCorrectionLevel: 'M' });
      }
      scheduleMaintenance(60_000);
      return { port: address.port, joinUrl: url };
    },
    async close() {
      closing = true;
      clearTimeout(maintenanceTimer);
      if (notification) clearTimeout(notification);
      server.closeIdleConnections();
      await new Promise<void>((resolve) => { void io.close(() => resolve()); });
      await maintenance;
      await db.close();
    },
  };
}
