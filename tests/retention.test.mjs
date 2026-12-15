import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDatabase } from '../dist/server/db.js';
import { GameService } from '../dist/server/game.js';
import { fixtureConfig } from './harness.mjs';

test('古い履歴を整理し、進行中・関連ステージ・直近の履歴を保護する', async (t) => {
  const config = await fixtureConfig({ LOCAL_DATA_DIR: 'memory://' });
  const db = await openDatabase(config);
  t.after(() => db.close());
  const game = new GameService(db, config);
  await game.initialize();
  const { game: active } = await game.snapshot();
  await game.act({ action: 'start', gameId: active.id, revision: active.revision });
  await game.changeStage({ action: 'reset', gameId: active.id, revision: active.revision + 1 });
  const { game: current } = await game.snapshot();
  await db.query(`UPDATE rimoconea.games SET archived_at = now() - interval '100 days',
    created_at = now() - interval '120 days' WHERE id = $1`, [active.id]);
  const { rows } = await db.query(`INSERT INTO rimoconea.games (id, name, archived_at, created_at)
    SELECT gen_random_uuid(), '古い履歴', now() - interval '100 days', now() - interval '110 days'
    FROM generate_series(1, 30) RETURNING id`);
  await db.query(`INSERT INTO rimoconea.games (id, name, stage, source_game_id, archived_at, created_at)
    VALUES (gen_random_uuid(), '進行中と関連するファイナル', 'FINAL', $1,
      now() - interval '100 days', now() - interval '130 days')`, [current.id]);
  assert.equal(await game.pruneGameHistory(), 2);
  assert.equal((await db.query('SELECT id FROM rimoconea.games WHERE id = $1', [active.id])).rows.length, 0);
  assert.equal((await db.query('SELECT id FROM rimoconea.questions WHERE game_id = $1', [active.id])).rows.length, 0);
  assert.equal((await db.query(`SELECT id FROM rimoconea.games WHERE stage = 'FINAL' AND source_game_id = $1`, [current.id])).rows.length, 1);
  assert.equal((await db.query('SELECT id FROM rimoconea.games WHERE id = ANY($1::uuid[])', [rows.map(({ id }) => id)])).rows.length, 29);
  assert.equal(await game.pruneGameHistory(), 0);
});
