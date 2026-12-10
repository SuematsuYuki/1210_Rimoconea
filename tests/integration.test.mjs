import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { io } from 'socket.io-client';
import { act, cleanupFixture, fixtureConfig, login, newToken, openFixture, request } from './harness.mjs';
import { openDatabase } from '../dist/server/db.js';

async function event(emitter, name) {
  return once(emitter, name, { signal: AbortSignal.timeout(8_000) });
}

test('クイズの全進行、権限、再接続、永続DBでの再起動とアーカイブ', async (t) => {
  const config = await fixtureConfig();
  let { app, base } = await openFixture(config);
  let socket;
  let reconnectingSocket;
  t.after(async () => {
    socket?.disconnect();
    reconnectingSocket?.disconnect();
    await app?.close();
    await cleanupFixture(config);
  });
  const state = (token) => request(base, '/api/state', { token });
  const alice = newToken();
  const bob = newToken();
  const carol = newToken();
  const cookie = await login(base);
  let game = (await state()).game;
  const originalId = game.id;

  await t.test('3画面・QR・ヘルスチェックと管理者認証', async () => {
    assert.deepEqual(await request(base, '/health'), { status: 'ok' });
    for (const path of ['/', '/host', '/screen']) {
      const page = await request(base, path, { raw: true });
      assert.match(await page.text(), /クイズ＄リモコネア/);
    }
    const png = await request(base, '/api/public/qr.png', { raw: true });
    assert.equal(png.headers.get('content-type'), 'image/png');
    assert.ok((await png.arrayBuffer()).byteLength > 100);
    const questions = await request(base, '/questions/sample.json', { raw: true, status: 404 });
    assert.doesNotMatch(await questions.text(), /アルミニウム製/);
    await request(base, '/api/host/state', { status: 401 });
    await request(base, '/api/host/login', { body: { password: 'bad' }, status: 401 });
    await act(base, undefined, game, 'start', 401);
    await request(base, '/api/host/action', {
      body: { action: 'start', gameId: game.id, revision: game.revision },
      cookie, origin: 'https://other.invalid', status: 403,
    });
    await request(base, `/api/host/games/${game.id}/answers.csv`, { status: 401 });
    await act(base, cookie, game, 'open', 409);
  });

  await t.test('参加登録・入力検証・同じ端末からの再送', async () => {
    await request(base, '/api/player/join', { token: alice, body: { gameId: game.id, nickname: ' ' }, status: 400 });
    const results = await Promise.all([
      request(base, '/api/player/join', { token: alice, body: { gameId: game.id, nickname: '=テスト' } }),
      request(base, '/api/player/join', { token: alice, body: { gameId: game.id, nickname: '=テスト' } }),
      request(base, '/api/player/join', { token: bob, body: { gameId: game.id, nickname: 'ボブ' } }),
      request(base, '/api/player/join', { token: carol, body: { gameId: game.id, nickname: 'キャロル' } }),
    ]);
    assert.equal(results[0].id, results[1].id);
    const aliceState = await state(alice);
    assert.equal(aliceState.player.id, results[0].id);
    assert.equal(aliceState.game.playerCount, 3);
    assert.equal((await state()).player, undefined);
    assert.equal((await state(newToken())).player, null);
  });

  await t.test('リアルタイム通知・不正イベント拒否・連打で二重進行しない', async () => {
    const badSocket = io(base, { reconnection: false, autoConnect: false });
    const connecting = event(badSocket, 'connect');
    badSocket.connect();
    await connecting;
    const disconnected = event(badSocket, 'disconnect');
    badSocket.emit('host:action', { action: 'finish' });
    assert.equal((await disconnected)[0], 'io server disconnect');
    assert.equal((await state()).game.phase, 'WAITING');
    socket = io(base, { autoConnect: false });
    const connected = event(socket, 'connect');
    socket.connect();
    await connected;
    const change = event(socket, 'changed');
    const outcomes = await Promise.all([
      request(base, '/api/host/action', { body: { action: 'start', gameId: game.id, revision: game.revision }, cookie, raw: true, status: 200 })
        .then(async (response) => { await response.json(); return 200; }).catch((error) => error.actual),
      request(base, '/api/host/action', { body: { action: 'start', gameId: game.id, revision: game.revision }, cookie, raw: true, status: 200 })
        .then(async (response) => { await response.json(); return 200; }).catch((error) => error.actual),
    ]);
    assert.deepEqual(outcomes.sort(), [200, 409]);
    await change;
    game = (await state()).game;
    assert.equal(game.phase, 'QUESTION_READY');
    assert.equal(game.revision, 1);
    assert.equal(game.questionCount, 10);
    const resumed = await request(base, '/api/player/join', { token: carol, body: { gameId: game.id, nickname: '再入場' } });
    assert.equal(resumed.id, (await state(carol)).player.id);
    assert.equal((await state(carol)).player.nickname, 'キャロル');
  });

  let answer;
  await t.test('受付開始から締切まで。DB保存、再送、正解データの非公開', async () => {
    answer = { gameId: game.id, questionId: game.question.id, choice: 'B' };
    await request(base, '/api/player/answer', { token: alice, body: answer, status: 409 });
    await act(base, cookie, game, 'open');
    game = (await state()).game;
    assert.equal(game.phase, 'QUESTION_OPEN');
    assert.equal(game.reveal, null);
    assert.equal(game.rankings, null);
    assert.equal(game.question.correct, undefined);
    assert.equal(game.question.explanation, undefined);
    await request(base, '/api/player/answer', { token: alice, body: { ...answer, choice: 'E' }, status: 400 });
    await request(base, '/api/player/answer', { token: newToken(), body: answer, status: 401 });
    const [first, retry] = await Promise.all([1, 2].map(() => request(base, '/api/player/answer', { token: alice, body: answer })));
    assert.deepEqual(first, retry);
    await request(base, '/api/player/answer', { token: bob, body: { ...answer, choice: 'A' } });
    await request(base, '/api/player/answer', { token: alice, body: { ...answer, choice: 'C' }, status: 409 });
    const publicState = (await state(alice));
    assert.equal(publicState.player.answer.correct, null);
    assert.equal(publicState.player.points, 0);
    assert.equal(publicState.game.distribution, null);
    assert.equal(publicState.game.answeredCount, 2);
    const host = (await request(base, '/api/host/state', { cookie })).host;
    assert.deepEqual(host.distribution.B, { count: 1, percentage: 50 });
    assert.equal(host.players.length, 3);
    await act(base, cookie, game, 'close');
    game = (await state()).game;
    assert.equal(game.phase, 'QUESTION_CLOSED');
    await request(base, '/api/player/answer', { token: alice, body: answer });
    await request(base, '/api/player/answer', { token: carol, body: answer, status: 409 });
  });

  await t.test('Socket.IO 自動再接続とサーバー再起動後の同一参加者・回答復元', async () => {
    const sound = { gameId: game.id, revision: game.revision, heartbeat: true, volume: 48 };
    await request(base, '/api/host/sound', { body: sound, status: 401 });
    await request(base, '/api/host/sound', { cookie, body: { ...sound, volume: 101 }, status: 400 });
    await request(base, '/api/host/sound', { cookie, body: sound });
    assert.deepEqual((await state()).game.sound, { bgm: true, heartbeat: true, volume: 48 });
    const firstConnection = socket.id;
    const resumed = event(socket, 'connect');
    socket.io.engine.close();
    await resumed;
    assert.notEqual(socket.id, firstConnection);
    assert.equal((await state(alice)).player.answer.choice, 'B');
    await app.close();
    app = undefined;
    const port = new URL(base).port;
    reconnectingSocket = io(base, { autoConnect: false, reconnectionDelay: 50, reconnectionDelayMax: 200 });
    const offline = event(reconnectingSocket, 'connect_error');
    reconnectingSocket.connect();
    await offline;
    const online = event(reconnectingSocket, 'connect');
    await delay(100);
    ({ app, base } = await openFixture({ ...config, PORT: Number(port) }));
    await online;
    const restored = await state(alice);
    assert.equal(restored.game.id, originalId);
    assert.equal(restored.game.phase, 'QUESTION_CLOSED');
    assert.equal(restored.player.answer.choice, 'B');
    assert.equal(restored.player.nickname, '=テスト');
    assert.equal(restored.game.answeredCount, 2);
    assert.deepEqual(restored.game.sound, { bgm: true, heartbeat: true, volume: 48 });
    assert.ok((await request(base, '/api/host/state', { cookie })).host);
  });

  await t.test('正誤・点数・同点順位・不正解後の回答・過去CSV', async () => {
    await act(base, cookie, game, 'reveal');
    await act(base, cookie, game, 'reveal', 409);
    game = (await state()).game;
    assert.equal(game.reveal.correct, 'B');
    assert.deepEqual(game.sound, { bgm: true, heartbeat: false, volume: 48 });
    await request(base, '/api/host/sound', { cookie, body: { gameId: game.id, revision: game.revision, heartbeat: true }, status: 409 });
    const correct = (await state(alice)).player;
    assert.equal(correct.answer.correct, true);
    assert.ok(correct.answer.speedBonus > 0 && correct.answer.speedBonus <= 20);
    assert.equal(correct.points, 100 + correct.answer.speedBonus);
    const incorrect = (await state(bob)).player;
    assert.equal(incorrect.answer.correct, false);
    assert.equal(incorrect.points, 0);
    assert.deepEqual(game.rankings.map((entry) => entry.rank), [1, 2, 2]);
    await act(base, cookie, game, 'finish', 409);
    let bobPoints;
    for (let round = 2; round <= game.questionCount; round++) {
      for (const action of ['next', 'open', 'close', 'reveal']) {
        await act(base, cookie, game, action);
        game = (await state()).game;
        if (round === 2 && action === 'open') {
          await request(base, '/api/player/answer', {
            token: bob, body: { gameId: game.id, questionId: game.question.id, choice: 'A' },
          });
        }
        if (round === 2 && action === 'reveal') {
          const result = (await state(bob)).player;
          assert.ok(result.answer.speedBonus > 0 && result.answer.speedBonus <= 40);
          bobPoints = 200 + result.answer.speedBonus;
        }
      }
    }
    await act(base, cookie, game, 'next', 409);
    await act(base, cookie, game, 'finish');
    game = (await state()).game;
    assert.equal(game.phase, 'FINISHED');
    assert.equal((await state(bob)).player.rank, 1);
    assert.equal((await state(bob)).player.points, bobPoints);
    await request(base, '/api/player/join', { token: newToken(), body: { gameId: game.id, nickname: '試合後' }, status: 409 });
    await act(base, cookie, game, 'new');
    game = (await state(alice)).game;
    assert.equal(game.phase, 'WAITING');
    assert.equal(game.playerCount, 0);
    assert.notEqual(game.id, originalId);
    const past = await request(base, `/api/host/games/${originalId}/answers.csv`, { cookie, raw: true });
    assert.match(past.headers.get('content-type'), /text\/csv/);
    const csv = await past.text();
    assert.equal(csv.trim().split('\r\n').length, 4);
    assert.match(csv, /"'=テスト"/);
    assert.ok(csv.includes(`"B","true","${correct.points}"`));
    assert.match(csv.split('\r\n')[0], /,speed_bonus$/);
  });
});

test('PostgreSQL が同一参加者・同一問題への二重記録を拒否する', async (t) => {
  const config = await fixtureConfig({ LOCAL_DATA_DIR: 'memory://' });
  const db = await openDatabase(config);
  t.after(() => db.close());
  const [game, question, player, answer, duplicate] = Array.from({ length: 5 }, () => crypto.randomUUID());
  await db.transaction(async (tx) => {
    await tx.query("INSERT INTO rimoconea.games (id, name) VALUES ($1, 'test')", [game]);
    await tx.query(`INSERT INTO rimoconea.questions
      (id, game_id, source_id, position, text, options, correct_choice, points, explanation)
      VALUES ($1, $2, 'test', 1, 'test', '{"A":"a","B":"b","C":"c","D":"d"}', 'B', 1, 'test')`, [question, game]);
    await tx.query("INSERT INTO rimoconea.players (id, game_id, nickname, token_hash) VALUES ($1, $2, 'test', $3)",
      [player, game, newToken()]);
    await tx.query(`INSERT INTO rimoconea.answers
      (id, game_id, player_id, question_id, choice, response_ms, answered_at)
      VALUES ($1, $2, $3, $4, 'B', 500, clock_timestamp())`, [answer, game, player, question]);
  });
  await assert.rejects(db.query(`INSERT INTO rimoconea.answers
    (id, game_id, player_id, question_id, choice, response_ms, answered_at)
    VALUES ($1, $2, $3, $4, 'A', 500, clock_timestamp())`, [duplicate, game, player, question]), { code: '23505' });
});
