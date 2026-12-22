import { createHash, randomInt, randomUUID } from 'node:crypto';
import { canJoinGame, canPlayHeartbeat, choices, maxSpeedBonus, speedBonusWindowMs } from '../shared/game.js';
import type { Action, Choice, DistributionData, GameHistory, LifelineKind, Options, Phase, PlayerView, PublicGame, QuestionDraft, QuestionHistoryEntry, QuestionTarget, RankingEntry, Snapshot, SoundSettings, Stage, StageAction } from '../shared/game.js';
import type { Config } from './config.js';
import type { Database, Queryable } from './db.js';
import { hasQuestionImages, insertQuestions, loadQuestions, readQuestions } from './questions.js';

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

interface GameRow {
  id: string; name: string; phase: Phase; revision: number; current_question_id: string | null;
  bgm_enabled: boolean; sound_volume: number; heartbeat_enabled: boolean;
  stage: Stage; source_game_id: string | null; finalist_id: string | null; question_revision: number;
  speed_bonus_enabled: boolean;
}
interface QuestionRow {
  id: string; position: number; text: string; options: Options;
  images: QuestionDraft['images'] | null;
  points: number; correct_choice: Choice; explanation: string;
}
interface RankingRow { id: string; nickname: string; points: number; token_hash: string }
interface AnswerRow { player_id: string; choice: Choice; correct: boolean | null; awarded_points: number | null; speed_bonus: number | null }
interface LifelineRow {
  question_id: string; kind: LifelineKind; eliminated: Choice[] | null; hint: string | null; closed_at: Date | null;
}
interface VoteRow { player_id: string; choice: Choice }

const transitions: Record<Action, { from: Phase; to: Phase }> = {
  start: { from: 'WAITING', to: 'QUESTION_OPEN' },
  open: { from: 'QUESTION_READY', to: 'QUESTION_OPEN' },
  close: { from: 'QUESTION_OPEN', to: 'QUESTION_CLOSED' },
  reveal: { from: 'QUESTION_CLOSED', to: 'ANSWER_REVEALED' },
  next: { from: 'ANSWER_REVEALED', to: 'QUESTION_OPEN' },
  finish: { from: 'ANSWER_REVEALED', to: 'FINISHED' },
  new: { from: 'FINISHED', to: 'WAITING' },
};

async function lockCurrent(tx: Queryable, lock: 'UPDATE' | 'SHARE') {
  const { rows: [pointer] } = await tx.query<{ game_id: string | null }>(
    `SELECT game_id FROM rimoconea.current_game WHERE singleton FOR ${lock}`,
  );
  if (!pointer?.game_id) return null;
  const { rows: [game] } = await tx.query<GameRow>(
    `SELECT id, name, phase, revision, current_question_id, bgm_enabled, sound_volume, heartbeat_enabled,
      stage, source_game_id, finalist_id, question_revision, speed_bonus_enabled
     FROM rimoconea.games WHERE id = $1`,
    [pointer.game_id],
  );
  if (!game) throw new Error('Current game is missing');
  return game;
}

async function readRanking(tx: Queryable, gameId: string) {
  const { rows } = await tx.query<RankingRow>(`
    SELECT p.id, p.nickname, p.token_hash, COALESCE(SUM(a.awarded_points), 0)::integer AS points
    FROM rimoconea.players p LEFT JOIN rimoconea.answers a ON a.player_id = p.id
    WHERE p.game_id = $1 GROUP BY p.id ORDER BY points DESC, p.joined_at, p.id`, [gameId]);
  return rows;
}

async function resumeGame(tx: Queryable, gameId: string) {
  await tx.query(`
    UPDATE rimoconea.questions q SET opened_at = CASE WHEN g.phase = 'QUESTION_READY' THEN clock_timestamp()
      ELSE q.opened_at + (clock_timestamp() - g.paused_at) END
    FROM rimoconea.games g WHERE g.id = $1 AND q.id = g.current_question_id
      AND (g.phase = 'QUESTION_READY' OR (g.phase = 'QUESTION_OPEN' AND g.paused_at IS NOT NULL))`, [gameId]);
  await tx.query(`
    UPDATE rimoconea.games SET paused_at = NULL,
      phase = CASE WHEN phase = 'QUESTION_READY' THEN 'QUESTION_OPEN' ELSE phase END,
      revision = revision + 1
    WHERE id = $1 AND (paused_at IS NOT NULL OR phase = 'QUESTION_READY')`, [gameId]);
  await tx.query('UPDATE rimoconea.current_game SET game_id = $1 WHERE singleton', [gameId]);
}

async function finalQuestions(tx: Queryable, gameId: string) {
  const { rows: [game] } = await tx.query<{ final_questions: QuestionDraft[] | null }>(
    'SELECT final_questions FROM rimoconea.games WHERE id = $1', [gameId],
  );
  return game.final_questions ?? loadQuestions('questions/final.json');
}

async function getPlayer(tx: Queryable, gameId: string, token: string) {
  const { rows: [player] } = await tx.query<{ id: string }>(
    'SELECT id FROM rimoconea.players WHERE game_id = $1 AND token_hash = $2', [gameId, hashToken(token)],
  );
  return player;
}

async function copyPlayers(tx: Queryable, fromGameId: string, toGameId: string) {
  await tx.query(`
    INSERT INTO rimoconea.players (id, game_id, nickname, token_hash, joined_at)
    SELECT gen_random_uuid(), $2, nickname, token_hash, joined_at FROM rimoconea.players WHERE game_id = $1
    ON CONFLICT (game_id, token_hash) DO NOTHING`, [fromGameId, toGameId]);
}

async function readLifelines(tx: Queryable, gameId: string) {
  const { rows } = await tx.query<LifelineRow>(
    'SELECT question_id, kind, eliminated, hint, closed_at FROM rimoconea.lifelines WHERE game_id = $1', [gameId],
  );
  return rows;
}

function audiencePoll(rows: LifelineRow[], questionId: string | null) {
  return rows.find((row) => row.question_id === questionId && row.kind === 'audience');
}

function distributionFor(rows: { choice: Choice }[]): DistributionData {
  const distribution: DistributionData = {
    A: { count: 0, percentage: 0 }, B: { count: 0, percentage: 0 },
    C: { count: 0, percentage: 0 }, D: { count: 0, percentage: 0 },
  };
  for (const row of rows) distribution[row.choice].count++;
  if (rows.length) {
    for (const choice of choices) {
      distribution[choice].percentage = Math.round(distribution[choice].count * 1000 / rows.length) / 10;
    }
  }
  return distribution;
}

interface SnapshotData {
  publicGame: PublicGame;
  players: RankingEntry[];
  finalTotals: { individual: number; final: number; combined: number } | null;
  entriesByToken: Map<string, RankingEntry>;
  answers: Map<string, AnswerRow>;
  votes: Map<string, Choice>;
  distribution: NonNullable<PublicGame['distribution']>;
  history: GameHistory[];
}

export class GameService {
  private cached?: { expires: number; promise: Promise<SnapshotData> };

  constructor(private db: Database, private config: Config) {}

  async pruneGameHistory() {
    const days = this.config.GAME_HISTORY_RETENTION_DAYS;
    if (!days) return 0;
    const count = await this.db.transaction(async (tx) => {
      const active = await lockCurrent(tx, 'UPDATE');
      if (!active) return 0;
      const { rows } = await tx.query<{ id: string }>(`
        SELECT g.id FROM rimoconea.games g
        WHERE g.id <> $1 AND g.source_game_id IS DISTINCT FROM $1
          AND GREATEST(g.finished_at, g.archived_at) < now() - make_interval(days => $2)
          AND g.id NOT IN (SELECT id FROM rimoconea.games ORDER BY created_at DESC, id DESC LIMIT 30)
          AND NOT EXISTS (SELECT 1 FROM rimoconea.games child WHERE child.source_game_id = g.id)
        ORDER BY GREATEST(g.finished_at, g.archived_at), g.id LIMIT 10`, [active.id, days]);
      if (!rows.length) return 0;
      const ids = rows.map((row) => row.id);
      await tx.query(`UPDATE rimoconea.games SET current_question_id = NULL, finalist_id = NULL,
        phase = 'WAITING', started_at = NULL, finished_at = NULL WHERE id = ANY($1::uuid[])`, [ids]);
      // Delete dependents before their parent while holding the game transition lock.
      for (const table of ['question_backups', 'audience_votes', 'lifelines', 'answers', 'questions', 'players']) {
        await tx.query(`DELETE FROM rimoconea.${table} WHERE game_id = ANY($1::uuid[])`, [ids]);
      }
      await tx.query('DELETE FROM rimoconea.games WHERE id = ANY($1::uuid[])', [ids]);
      return ids.length;
    });
    if (count) this.cached = undefined;
    return count;
  }

  async initialize() {
    await this.db.transaction(async (tx) => {
      const active = await lockCurrent(tx, 'UPDATE');
      if (!active) await this.create(tx, this.config.GAME_NAME);
      else if (active.phase === 'QUESTION_READY') await resumeGame(tx, active.id);
    });
  }

  private async create(tx: Queryable, name: string, source?: GameRow) {
    const questions = source ? await readQuestions(tx, source.id) : await loadQuestions(this.config.QUESTION_FILE);
    const final = source ? await finalQuestions(tx, source.id) : null;
    const id = randomUUID();
    await tx.query('INSERT INTO rimoconea.games (id, name, final_questions, speed_bonus_enabled) VALUES ($1, $2, $3::jsonb, $4)',
      [id, name, final && JSON.stringify(final), source?.speed_bonus_enabled ?? true]);
    await insertQuestions(tx, id, questions);
    await tx.query('UPDATE rimoconea.current_game SET game_id = $1 WHERE singleton', [id]);
  }

  private async copyGame(tx: Queryable, source: GameRow, questions: QuestionDraft[], {
    finalist, keepPlayers = true,
  }: { finalist?: { sourceGameId: string; oldPlayerId?: string }; keepPlayers?: boolean } = {}) {
    const id = randomUUID();
    await tx.query(`
      INSERT INTO rimoconea.games (id, name, bgm_enabled, sound_volume, final_questions, speed_bonus_enabled)
      SELECT $1, name, bgm_enabled, sound_volume, final_questions, $3 FROM rimoconea.games WHERE id = $2`,
    [id, source.id, !finalist && source.speed_bonus_enabled]);
    await insertQuestions(tx, id, questions);
    if (keepPlayers) await copyPlayers(tx, source.id, id);
    if (finalist) {
      await tx.query(`
        UPDATE rimoconea.games SET stage = 'FINAL', source_game_id = $2, finalist_id = (
          SELECT new.id FROM rimoconea.players new JOIN rimoconea.players old ON new.token_hash = old.token_hash
          WHERE new.game_id = $1 AND old.id = $3
        ) WHERE id = $1`, [id, finalist.sourceGameId, finalist.oldPlayerId ?? null]);
    }
    await tx.query('UPDATE rimoconea.current_game SET game_id = $1 WHERE singleton', [id]);
  }

  async editQuestions(target: QuestionTarget) {
    return this.db.transaction(async (tx) => {
      const game = await lockCurrent(tx, 'SHARE');
      if (!game || (target === 'final' && game.stage !== 'INDIVIDUAL')) throw new HttpError(409, '対象のゲームを開いてください。');
      return {
        gameId: game.id, version: game.question_revision,
        questions: target === 'final' ? await finalQuestions(tx, game.id) : await readQuestions(tx, game.id),
      };
    });
  }

  async questionHistory(target: QuestionTarget, source?: Pick<QuestionHistoryEntry, 'kind' | 'id'>) {
    return this.db.transaction(async (tx) => {
      const game = await lockCurrent(tx, 'SHARE');
      if (!game || (target === 'final' && game.stage !== 'INDIVIDUAL')) throw new HttpError(409, '対象のゲームを開いてください。');
      const stage = target === 'final' ? 'FINAL' : game.stage;
      // For a final editor, both a live final stage and a saved final template are useful recovery sources.
      const { rows: entries } = await tx.query<QuestionHistoryEntry>(`
        SELECT g.id, 'game' AS kind, g.name, g.stage, g.created_at AS at
        FROM rimoconea.games g WHERE g.id <> $1 AND
          (g.stage = $2 OR ($2 = 'FINAL' AND g.final_questions IS NOT NULL))
          AND ($3::text IS NULL OR ($3 = 'game' AND g.id = $4))
        UNION ALL
        SELECT b.id, 'backup', g.name, CASE WHEN b.target = 'final' THEN 'FINAL' ELSE g.stage END, b.created_at
        FROM rimoconea.question_backups b JOIN rimoconea.games g ON g.id = b.game_id
        WHERE (CASE WHEN b.target = 'final' THEN 'FINAL' ELSE g.stage END) = $2
          AND ($3::text IS NULL OR ($3 = 'backup' AND b.id = $4))
        ORDER BY at DESC, id`, [game.id, stage, source?.kind ?? null, source?.id ?? null]);
      if (!source) return entries;
      const entry = entries[0];
      if (!entry) throw new HttpError(404, '指定した問題履歴が見つかりません。');
      if (entry.kind === 'backup') {
        const { rows: [backup] } = await tx.query<{ questions: QuestionDraft[] }>(
          'SELECT questions FROM rimoconea.question_backups WHERE id = $1', [entry.id]);
        return { questions: backup.questions };
      }
      const questions = stage === 'FINAL' && entry.stage === 'INDIVIDUAL'
        ? await finalQuestions(tx, entry.id) : await readQuestions(tx, entry.id);
      return { questions };
    });
  }

  async saveQuestions(input: { gameId: string; version: number; target: QuestionTarget; questions: QuestionDraft[] }) {
    await this.db.transaction(async (tx) => {
      const game = await lockCurrent(tx, 'UPDATE');
      if (!game || game.id !== input.gameId || game.question_revision !== input.version) {
        throw new HttpError(409, '問題が更新されました。編集画面を読み直してください。');
      }
      if (input.target === 'final' && game.stage !== 'INDIVIDUAL') {
        throw new HttpError(409, '個人戦からファイナル用の問題を編集してください。');
      }
      if (input.target === 'current' && game.phase !== 'WAITING') throw new HttpError(409, '出題前に問題を編集してください。');
      if (!await hasQuestionImages(tx, input.questions)) {
        throw new HttpError(400, '保存先にない画像が含まれています。画像を選び直してください。');
      }
      const previous = input.target === 'final' ? await finalQuestions(tx, game.id) : await readQuestions(tx, game.id);
      await tx.query('INSERT INTO rimoconea.question_backups (game_id, target, questions) VALUES ($1, $2, $3::jsonb)',
        [game.id, input.target, JSON.stringify(previous)]);
      if (input.target === 'final') {
        await tx.query('UPDATE rimoconea.games SET final_questions = $2::jsonb WHERE id = $1',
          [game.id, JSON.stringify(input.questions)]);
      } else {
        await tx.query('DELETE FROM rimoconea.questions WHERE game_id = $1', [game.id]);
        await insertQuestions(tx, game.id, input.questions);
      }
      await tx.query('UPDATE rimoconea.games SET question_revision = question_revision + 1 WHERE id = $1', [game.id]);
    });
    this.cached = undefined;
    return { version: input.version + 1 };
  }

  async changeStage(input: { gameId: string; revision: number; action: StageAction; finalistId?: string }) {
    await this.db.transaction(async (tx) => {
      const game = await lockCurrent(tx, 'UPDATE');
      if (!game || game.id !== input.gameId || game.revision !== input.revision) {
        throw new HttpError(409, '進行状況が更新されました。画面を確認してください。');
      }
      await tx.query(`
        UPDATE rimoconea.games SET heartbeat_enabled = false, revision = revision + 1,
          paused_at = CASE WHEN phase = 'QUESTION_OPEN' THEN clock_timestamp() ELSE NULL END
        WHERE id = $1`, [game.id]);
      if (input.action === 'reset' || input.action === 'clearPlayers') {
        const keepPlayers = input.action === 'reset';
        if (keepPlayers && game.phase === 'WAITING') throw new HttpError(409, 'すでに出題前の状態です。');
        if (!keepPlayers && game.stage !== 'INDIVIDUAL') throw new HttpError(409, '個人戦に戻って参加者をクリアしてください。');
        const finalist = game.source_game_id
          ? { sourceGameId: game.source_game_id, oldPlayerId: game.finalist_id ?? undefined } : undefined;
        await this.copyGame(tx, game, await readQuestions(tx, game.id), { finalist, keepPlayers });
        await tx.query('UPDATE rimoconea.games SET archived_at = clock_timestamp() WHERE id = $1', [game.id]);
        return;
      }
      if (input.action === 'individual') {
        if (!game.source_game_id) throw new HttpError(409, 'ファイナルステージでのみ個人戦に戻れます。');
        await resumeGame(tx, game.source_game_id);
        return;
      }
      if (game.stage !== 'INDIVIDUAL') throw new HttpError(409, '個人戦からファイナルへ切り替えてください。');
      const finalist = input.finalistId
        ? (await readRanking(tx, game.id)).slice(0, 3).find((entry) => entry.id === input.finalistId) : undefined;
      if (input.finalistId && !finalist) throw new HttpError(409, '個人戦の上位3人から登壇者を選んでください。');
      const { rows: [previous] } = await tx.query<{ id: string }>(`
        SELECT g.id FROM rimoconea.games g LEFT JOIN rimoconea.players p ON p.id = g.finalist_id
        WHERE g.source_game_id = $1 AND p.token_hash IS NOT DISTINCT FROM $2 AND g.archived_at IS NULL
        ORDER BY g.created_at DESC LIMIT 1`, [game.id, finalist?.token_hash ?? null]);
      if (previous) {
        await copyPlayers(tx, game.id, previous.id);
        await resumeGame(tx, previous.id);
      } else {
        await this.copyGame(tx, game, await finalQuestions(tx, game.id), { finalist: { sourceGameId: game.id, oldPlayerId: finalist?.id } });
      }
    });
    this.cached = undefined;
  }

  async act(input: { action: Action; gameId: string; revision: number; name?: string }) {
    await this.db.transaction(async (tx) => {
      const game = await lockCurrent(tx, 'UPDATE');
      if (!game || game.id !== input.gameId || game.revision !== input.revision) {
        throw new HttpError(409, '進行状況が更新されました。画面を確認してください。');
      }
      const transition = transitions[input.action];
      if (game.phase !== transition.from) throw new HttpError(409, '現在の状態ではこの操作を実行できません。');
      if (input.action === 'start' && game.stage === 'FINAL' && !game.finalist_id) {
        throw new HttpError(409, '個人戦に戻り、登壇者を1人選んでください。');
      }
      if (game.current_question_id && ['open', 'close'].includes(input.action)) {
        const poll = audiencePoll(await readLifelines(tx, game.id), game.current_question_id);
        if (poll && !poll.closed_at) throw new HttpError(409, '会場投票を締め切ってください。');
      }
      if (input.action === 'new') {
        if (game.stage === 'FINAL') throw new HttpError(409, '個人戦に戻ってから新しいゲームを作成してください。');
        await this.create(tx, input.name ?? this.config.GAME_NAME, game);
        return;
      }
      let questionId = game.current_question_id;
      if (input.action === 'start' || input.action === 'next' || input.action === 'finish') {
        const { rows: [next] } = await tx.query<{ id: string }>(`
          SELECT id FROM rimoconea.questions
          WHERE game_id = $1 AND position > COALESCE(
            (SELECT position FROM rimoconea.questions WHERE id = $2), 0)
          ORDER BY position LIMIT 1`, [game.id, questionId]);
        if (input.action === 'finish') {
          if (next) throw new HttpError(409, '出題が残っています。');
        } else {
          if (!next) throw new HttpError(409, '次の問題がありません。');
          questionId = next.id;
        }
      }
      if (transition.to === 'QUESTION_OPEN') {
        await tx.query('UPDATE rimoconea.questions SET opened_at = clock_timestamp() WHERE id = $1', [questionId]);
      }
      if (input.action === 'reveal') {
        const { rows: [question] } = await tx.query<{ points: number }>(
          'SELECT points FROM rimoconea.questions WHERE id = $1', [questionId],
        );
        const cap = game.stage === 'INDIVIDUAL' && game.speed_bonus_enabled ? maxSpeedBonus(question.points) : 0;
        await tx.query(`
          WITH scores AS (
            SELECT a.id, a.choice = q.correct_choice AS correct, q.points,
              CASE WHEN a.choice = q.correct_choice
                THEN (($2::bigint * GREATEST(0, $3::integer - a.response_ms) + $3::integer - 1) / $3::integer)::integer
                ELSE 0 END AS bonus
            FROM rimoconea.answers a JOIN rimoconea.questions q ON q.id = a.question_id
            WHERE q.id = $1
          )
          UPDATE rimoconea.answers AS answer SET
            correct = scores.correct, speed_bonus = scores.bonus,
            awarded_points = CASE WHEN scores.correct THEN scores.points + scores.bonus ELSE 0 END
          FROM scores WHERE answer.id = scores.id`, [questionId, cap, speedBonusWindowMs]);
        await tx.query('UPDATE rimoconea.questions SET revealed_at = clock_timestamp() WHERE id = $1', [questionId]);
      }
      await tx.query(`
        UPDATE rimoconea.games SET phase = $2, revision = revision + 1, current_question_id = $3,
          started_at = COALESCE(started_at, clock_timestamp()),
          finished_at = CASE WHEN $2 = 'FINISHED' THEN clock_timestamp() ELSE finished_at END,
          heartbeat_enabled = heartbeat_enabled AND $2 IN ('QUESTION_OPEN', 'QUESTION_CLOSED')
        WHERE id = $1`, [game.id, transition.to, questionId]);
    });
    this.cached = undefined;
  }

  async setSpeedBonus(gameId: string, revision: number, enabled: boolean) {
    await this.db.transaction(async (tx) => {
      const game = await lockCurrent(tx, 'UPDATE');
      if (!game || game.id !== gameId || game.revision !== revision) {
        throw new HttpError(409, '進行状況が更新されました。画面を確認してください。');
      }
      if (game.stage !== 'INDIVIDUAL' || game.phase !== 'WAITING') {
        throw new HttpError(409, 'スピードボーナスは個人戦の出題前に設定できます。');
      }
      await tx.query('UPDATE rimoconea.games SET speed_bonus_enabled = $2, revision = revision + 1 WHERE id = $1',
        [gameId, enabled]);
    });
    this.cached = undefined;
  }

  async setSound(gameId: string, revision: number, sound: Partial<SoundSettings>) {
    await this.db.transaction(async (tx) => {
      const game = await lockCurrent(tx, 'UPDATE');
      if (game?.id !== gameId) throw new HttpError(409, 'ゲームが切り替わりました。');
      if (sound.heartbeat && (game.revision !== revision || !canPlayHeartbeat(game.phase))) {
        throw new HttpError(409, '現在の進行状況では心音を開始できません。');
      }
      await tx.query(`
        UPDATE rimoconea.games SET bgm_enabled = COALESCE($2, bgm_enabled),
          sound_volume = COALESCE($3, sound_volume), heartbeat_enabled = COALESCE($4, heartbeat_enabled)
        WHERE id = $1`, [game.id, sound.bgm ?? null, sound.volume ?? null, sound.heartbeat ?? null]);
    });
    this.cached = undefined;
  }

  async useLifeline(input: { gameId: string; revision: number; kind: LifelineKind | 'closeAudience'; hint?: string }) {
    await this.db.transaction(async (tx) => {
      const game = await lockCurrent(tx, 'UPDATE');
      if (!game || game.id !== input.gameId || game.revision !== input.revision || !game.current_question_id ||
        (game.phase !== 'QUESTION_READY' && game.phase !== 'QUESTION_OPEN')) {
        throw new HttpError(409, '現在はライフラインを操作できません。');
      }
      const rows = await readLifelines(tx, game.id);
      const audience = audiencePoll(rows, game.current_question_id);
      if (input.kind === 'closeAudience') {
        if (!audience) throw new HttpError(409, '会場投票は開始されていません。');
        if (!audience.closed_at) {
          await tx.query(`UPDATE rimoconea.lifelines SET closed_at = clock_timestamp() WHERE game_id = $1 AND kind = 'audience'`,
            [game.id]);
          if (game.phase === 'QUESTION_OPEN' && game.stage === 'INDIVIDUAL' && game.speed_bonus_enabled) {
            await tx.query('UPDATE rimoconea.questions SET opened_at = clock_timestamp() WHERE id = $1', [game.current_question_id]);
          }
        }
        return;
      }
      if (input.kind === 'audience' && game.stage === 'FINAL' && !game.finalist_id) {
        throw new HttpError(409, '会場投票を始めるには登壇者を選んでください。');
      }
      if (rows.some((row) => row.kind === input.kind)) throw new HttpError(409, 'このライフラインは使用済みです。');
      if (audience && !audience.closed_at) throw new HttpError(409, '会場投票を締め切ってください。');
      const { rows: [answer] } = await tx.query(
        'SELECT 1 FROM rimoconea.answers WHERE game_id = $1 AND question_id = $2 LIMIT 1', [game.id, game.current_question_id],
      );
      if (answer) throw new HttpError(409, 'この問題には回答済みの参加者がいます。');
      let eliminated: Choice[] | null = null;
      if (input.kind === 'narrow') {
        const { rows: [question] } = await tx.query<{ correct_choice: Choice }>(
          'SELECT correct_choice FROM rimoconea.questions WHERE id = $1', [game.current_question_id],
        );
        const wrong = choices.filter((choice) => choice !== question.correct_choice);
        wrong.splice(randomInt(wrong.length), 1);
        eliminated = wrong;
      }
      await tx.query(`
        INSERT INTO rimoconea.lifelines (game_id, question_id, kind, eliminated, hint)
        VALUES ($1, $2, $3, $4, $5)`, [game.id, game.current_question_id, input.kind, eliminated, input.hint ?? null]);
    });
    this.cached = undefined;
  }

  async audienceVote(input: { gameId: string; questionId: string; choice: Choice }, token: string) {
    const result = await this.db.transaction(async (tx) => {
      const game = await lockCurrent(tx, 'UPDATE');
      if (game?.id !== input.gameId) throw new HttpError(409, 'ゲームが切り替わりました。');
      const player = await getPlayer(tx, game.id, token);
      if (!player) throw new HttpError(401, '参加登録を確認してください。');
      if (game.stage === 'FINAL' && player.id === game.finalist_id) {
        throw new HttpError(403, 'オーディエンスは会場の参加者のみ投票できます。');
      }
      const params = [game.id, input.questionId, player.id];
      const { rows: [vote] } = await tx.query<{ choice: Choice }>(`
        SELECT choice FROM rimoconea.audience_votes WHERE game_id = $1 AND question_id = $2 AND player_id = $3`, params);
      if (vote) {
        if (vote.choice !== input.choice) throw new HttpError(409, '投票はすでに確定しています。');
        return vote;
      }
      const rows = await readLifelines(tx, game.id);
      const poll = audiencePoll(rows, game.current_question_id);
      if (game.current_question_id !== input.questionId || !poll || poll.closed_at) {
        throw new HttpError(409, 'この問題の会場投票は受付中ではありません。');
      }
      if (rows.some((row) => row.question_id === input.questionId && row.eliminated?.includes(input.choice))) {
        throw new HttpError(409, '公開中の選択肢から投票してください。');
      }
      await tx.query(`
        INSERT INTO rimoconea.audience_votes (game_id, question_id, player_id, choice) VALUES ($1, $2, $3, $4)`,
        [...params, input.choice]);
      return { choice: input.choice };
    });
    this.cached = undefined;
    return result;
  }

  async join(gameId: string, nickname: string, token: string) {
    const result = await this.db.transaction(async (tx) => {
      const game = await lockCurrent(tx, 'UPDATE');
      if (game?.id !== gameId) throw new HttpError(409, 'ゲームが切り替わりました。');
      if (game.stage === 'FINAL') throw new HttpError(403, 'ファイナルは会場スクリーンをご覧ください。');
      const existing = await getPlayer(tx, game.id, token);
      if (existing) return existing;
      if (!canJoinGame(game.phase)) throw new HttpError(409, 'ゲームが終了しました。最終結果をご覧ください。');
      const id = randomUUID();
      await tx.query('INSERT INTO rimoconea.players (id, game_id, nickname, token_hash) VALUES ($1, $2, $3, $4)',
        [id, game.id, nickname, hashToken(token)]);
      return { id };
    });
    this.cached = undefined;
    return result;
  }

  async answer(input: { gameId: string; questionId: string; choice: Choice }, actor: { token: string } | { host: true }) {
    const result = await this.db.transaction(async (tx) => {
      const { rows: [receipt] } = await tx.query<{ received_at: string }>(
        'SELECT clock_timestamp()::text AS received_at',
      );
      const game = await lockCurrent(tx, 'UPDATE');
      if (game?.id !== input.gameId) throw new HttpError(409, 'ゲームが切り替わりました。');
      if (game.stage === 'FINAL' && 'token' in actor) {
        throw new HttpError(403, 'ファイナルの口頭回答は司会者が入力します。');
      }
      if (game.stage === 'FINAL' && !game.finalist_id) throw new HttpError(409, '個人戦に戻って登壇者を選んでください。');
      const player = 'token' in actor ? await getPlayer(tx, game.id, actor.token) :
        game.finalist_id ? { id: game.finalist_id } : undefined;
      if (!player) throw new HttpError(401, '参加登録を確認してください。');
      const { rows: [existing] } = await tx.query<{ choice: Choice }>(
        'SELECT choice FROM rimoconea.answers WHERE player_id = $1 AND question_id = $2', [player.id, input.questionId],
      );
      if (existing) {
        if (existing.choice !== input.choice) throw new HttpError(409, '回答はすでに確定しています。');
        return { questionId: input.questionId, choice: existing.choice };
      }
      if (game.current_question_id !== input.questionId || game.phase !== 'QUESTION_OPEN') {
        throw new HttpError(409, 'この問題の回答受付は終了しています。');
      }
      const lifelines = await readLifelines(tx, game.id);
      const poll = audiencePoll(lifelines, input.questionId);
      if (poll && !poll.closed_at) throw new HttpError(409, '会場投票の締切までお待ちください。');
      if (lifelines.some((row) => row.question_id === input.questionId && row.eliminated?.includes(input.choice))) {
        throw new HttpError(409, '公開中の選択肢から回答してください。');
      }
      const { rows: [saved] } = await tx.query(`
        WITH stamp AS (SELECT $6::timestamptz AS value)
        INSERT INTO rimoconea.answers (id, game_id, player_id, question_id, choice, response_ms, answered_at)
        SELECT $1, $2, $3, q.id, $5, LEAST(2147483647,
          GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (stamp.value - q.opened_at)) * 1000)))::integer, stamp.value
        FROM rimoconea.questions q CROSS JOIN stamp WHERE q.id = $4 AND q.opened_at <= stamp.value
        RETURNING id`,
      [randomUUID(), game.id, player.id, input.questionId, input.choice, receipt.received_at]);
      if (!saved) throw new HttpError(409, '回答受付が始まってから送信してください。');
      return { questionId: input.questionId, choice: input.choice };
    });
    this.cached = undefined;
    return result;
  }

  private async readSnapshot(): Promise<SnapshotData> {
    return this.db.transaction(async (tx) => {
      const game = await lockCurrent(tx, 'SHARE');
      if (!game) throw new Error('Active game was not initialized');
      const { rows: [question] } = await tx.query<QuestionRow>(
        'SELECT id, position, text, options, images, points, correct_choice, explanation FROM rimoconea.questions WHERE id = $1',
        [game.current_question_id],
      );
      const { rows: [{ count }] } = await tx.query<{ count: number }>(
        'SELECT COUNT(*)::integer AS count FROM rimoconea.questions WHERE game_id = $1', [game.id],
      );
      const ranked = await readRanking(tx, game.id);
      const entriesByToken = new Map<string, RankingEntry>();
      let rank = 0;
      const entries = ranked.map((row, index) => {
        if (row.points !== ranked[index - 1]?.points) rank = index + 1;
        const entry = { id: row.id, nickname: row.nickname, points: row.points, rank };
        entriesByToken.set(row.token_hash, entry);
        return entry;
      });
      const finalist = game.finalist_id ? entries.find((entry) => entry.id === game.finalist_id) : undefined;
      const players = game.stage === 'INDIVIDUAL' ? entries : finalist ? [{ ...finalist, rank: 1 }] : [];
      let finalTotals: SnapshotData['finalTotals'] = null;
      if (finalist && game.source_game_id) {
        const sourceToken = ranked.find((row) => row.id === finalist.id)?.token_hash;
        const { rows: [{ points }] } = await tx.query<{ points: number }>(`
          SELECT COALESCE(SUM(a.awarded_points), 0)::integer AS points
          FROM rimoconea.players p JOIN rimoconea.answers a ON a.player_id = p.id
          WHERE p.game_id = $1 AND p.token_hash = $2`, [game.source_game_id, sourceToken]);
        finalTotals = { individual: points, final: finalist.points, combined: points + finalist.points };
      }
      const { rows: answers } = await tx.query<AnswerRow>(
        'SELECT player_id, choice, correct, awarded_points, speed_bonus FROM rimoconea.answers WHERE game_id = $1 AND question_id = $2',
        [game.id, game.current_question_id],
      );
      const { rows: history } = await tx.query<GameHistory>(`
        SELECT id, name,
          to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt",
          to_char(finished_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "finishedAt",
          stage, archived_at IS NOT NULL AS archived
        FROM rimoconea.games ORDER BY created_at DESC`);
      const distribution = distributionFor(answers);
      const lifelines = await readLifelines(tx, game.id);
      const active = lifelines.filter((row) => row.question_id === game.current_question_id);
      const poll = audiencePoll(active, game.current_question_id);
      const votes = poll ? (await tx.query<VoteRow>(
        'SELECT player_id, choice FROM rimoconea.audience_votes WHERE game_id = $1 AND question_id = $2',
        [game.id, game.current_question_id],
      )).rows : [];
      const revealed = game.phase === 'ANSWER_REVEALED' || game.phase === 'FINISHED';
      return {
        players, entriesByToken, distribution, history, finalTotals,
        answers: new Map(answers.map((answer) => [answer.player_id, answer])),
        votes: new Map(votes.map((vote) => [vote.player_id, vote.choice])),
        publicGame: {
          id: game.id, name: game.name, phase: game.phase, revision: game.revision,
          stage: game.stage, finalist: finalist ? { nickname: finalist.nickname } : null,
          speedBonusEnabled: game.stage === 'INDIVIDUAL' && game.speed_bonus_enabled,
          sound: { bgm: game.bgm_enabled, volume: game.sound_volume, heartbeat: game.heartbeat_enabled },
          lifelines: {
            used: lifelines.map((row) => row.kind),
            eliminated: active.find((row) => row.kind === 'narrow')?.eliminated ?? [],
            hint: active.find((row) => row.kind === 'hint')?.hint ?? null,
            audience: poll ? {
              open: !poll.closed_at, count: votes.length, distribution: poll.closed_at ? distributionFor(votes) : null,
            } : null,
          },
          question: question ? {
            id: question.id, order: question.position, text: question.text, options: question.options, points: question.points,
            ...(question.images && { images: question.images }),
          } : null,
          questionNumber: question?.position ?? 0,
          questionCount: count,
          playerCount: players.length,
          answeredCount: answers.length,
          distribution: game.phase === 'QUESTION_CLOSED' || revealed ? distribution : null,
          reveal: revealed && question ? { correct: question.correct_choice, explanation: question.explanation } : null,
          rankings: revealed || (game.stage === 'INDIVIDUAL' && (question?.position ?? 0) > 1) ? players : null,
        },
      };
    });
  }

  async snapshot(token?: string, host = false): Promise<Snapshot> {
    if (!this.cached || this.cached.expires < Date.now()) {
      const entry = { expires: Date.now() + 2_000, promise: this.readSnapshot() };
      this.cached = entry;
      entry.promise.catch(() => { if (this.cached === entry) this.cached = undefined; });
    }
    const data = await this.cached.promise;
    if (host) {
      return { game: data.publicGame, host: { players: data.players, distribution: data.distribution,
        history: data.history, finalTotals: data.finalTotals } };
    }
    if (!token) return { game: data.publicGame };
    const entry = data.entriesByToken.get(hashToken(token));
    const answer = entry ? data.answers.get(entry.id) : undefined;
    const question = data.publicGame.question;
    const player: PlayerView | null = entry ? {
      id: entry.id, nickname: entry.nickname, points: entry.points,
      rank: data.publicGame.phase === 'FINISHED'
        ? data.players.find((ranked) => ranked.id === entry.id)?.rank ?? null : null,
      canAnswer: data.publicGame.stage === 'INDIVIDUAL',
      canVote: data.publicGame.stage === 'INDIVIDUAL' || entry.id !== data.players[0]?.id,
      audienceVote: data.votes.get(entry.id) ?? null,
      answer: answer && question ? {
        questionId: question.id, choice: answer.choice, correct: answer.correct, points: answer.awarded_points,
        speedBonus: answer.speed_bonus,
      } : null,
    } : null;
    return { game: data.publicGame, player };
  }

  async csv(gameId: string) {
    const { rows } = await this.db.transaction(async (tx) => {
      const { rows: [game] } = await tx.query('SELECT id FROM rimoconea.games WHERE id = $1 FOR SHARE', [gameId]);
      if (!game) throw new HttpError(404, 'ゲームが見つかりません。');
      return tx.query<Record<string, string | number | boolean | null>>(`
        SELECT a.game_id, a.player_id, p.nickname, q.source_id, q.position, q.text, a.choice,
          a.correct, a.awarded_points, a.response_ms,
          to_char(a.answered_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS answered_at_utc, a.speed_bonus
        FROM rimoconea.answers a
        JOIN rimoconea.players p ON p.id = a.player_id
        JOIN rimoconea.questions q ON q.id = a.question_id
        WHERE a.game_id = $1 ORDER BY q.position, a.answered_at, a.id`, [gameId]);
    });
    const header = ['game_id', 'player_id', 'nickname', 'source_id', 'position', 'text', 'choice',
      'correct', 'awarded_points', 'response_ms', 'answered_at_utc', 'speed_bonus'];
    return '\uFEFF' + [header.join(','), ...rows.map((row) => header.map((key) => csvCell(row[key])).join(','))]
      .join('\r\n') + '\r\n';
  }
}

function csvCell(value: string | number | boolean | null) {
  let text = value === null ? '' : String(value);
  if (typeof value === 'string' && /^[\s\uFEFF]*[=+\-@＝＋－＠]|^[\t\r\n]/u.test(value)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}
