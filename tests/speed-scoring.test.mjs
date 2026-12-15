import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDatabase } from '../dist/server/db.js';
import { act, cleanupFixture, fixtureConfig, login, newToken, openFixture, request } from './harness.mjs';

test('個人戦の速度ボーナスは正解だけに付き、30秒境界と順位に反映される', async (t) => {
  const config = await fixtureConfig();
  let fixture = await openFixture(config);
  t.after(async () => {
    await fixture?.app.close();
    await cleanupFixture(config);
  });
  let cookie = await login(fixture.base);
  let { game } = await request(fixture.base, '/api/state');
  const cases = [
    { time: 0, choice: 'B', total: 120, bonus: 20 },
    { time: 15_000, choice: 'B', total: 110, bonus: 10 },
    { time: 29_999, choice: 'B', total: 101, bonus: 1 },
    { time: 30_000, choice: 'B', total: 100, bonus: 0 },
    { time: 0, choice: 'A', total: 0, bonus: 0 },
  ];
  const players = [];
  assert.equal(game.speedBonusEnabled, true);
  for (const row of cases) {
    const token = newToken();
    const { id } = await request(fixture.base, '/api/player/join', {
      token, body: { gameId: game.id, nickname: `${row.time}ms・${row.choice}` },
    });
    players.push({ ...row, token, id });
  }
  await act(fixture.base, cookie, game, 'start');
  ({ game } = await request(fixture.base, '/api/state'));
  for (const player of players) {
    await request(fixture.base, '/api/player/answer', {
      token: player.token, body: { gameId: game.id, questionId: game.question.id, choice: player.choice },
    });
    const { player: state } = await request(fixture.base, '/api/state', { token: player.token });
    assert.equal(state.answer.speedBonus, null);
    assert.equal(state.points, 0);
  }
  await act(fixture.base, cookie, game, 'close');
  ({ game } = await request(fixture.base, '/api/state'));
  await fixture.app.close();
  fixture = undefined;
  const db = await openDatabase(config);
  try {
    for (const player of players) {
      await db.query('UPDATE rimoconea.answers SET response_ms = $1 WHERE player_id = $2', [player.time, player.id]);
    }
  } finally {
    await db.close();
  }
  fixture = await openFixture(config);
  cookie = await login(fixture.base);
  await act(fixture.base, cookie, game, 'reveal');
  ({ game } = await request(fixture.base, '/api/state'));
  assert.deepEqual(game.rankings.map((entry) => entry.points), cases.map((row) => row.total));
  assert.deepEqual(game.rankings.map((entry) => entry.rank), [1, 2, 3, 4, 5]);
  for (const player of players) {
    const { player: state } = await request(fixture.base, '/api/state', { token: player.token });
    assert.equal(state.answer.speedBonus, player.bonus);
    assert.equal(state.answer.points, player.total);
  }
});

test('司会者が出題前に速度ボーナスを切り替えられ、OFFの場合は基本点だけになる', async (t) => {
  const { app, base } = await openFixture(await fixtureConfig({ LOCAL_DATA_DIR: 'memory://' }));
  t.after(() => app.close());
  const cookie = await login(base);
  const state = () => request(base, '/api/state');
  let { game } = await state();
  const toggle = (enabled, status = 200, auth = cookie) => request(base, '/api/host/speed-bonus', {
    cookie: auth, status, body: { gameId: game.id, revision: game.revision, enabled },
  });
  await toggle(false, 401, null);
  await toggle(false);
  ({ game } = await state());
  assert.equal(game.speedBonusEnabled, false);
  const token = newToken();
  await request(base, '/api/player/join', { token, body: { gameId: game.id, nickname: 'テスト参加者' } });
  await act(base, cookie, game, 'start');
  ({ game } = await state());
  await toggle(true, 409);
  await request(base, '/api/player/answer', {
    token, body: { gameId: game.id, questionId: game.question.id, choice: 'B' },
  });
  await act(base, cookie, game, 'close');
  ({ game } = await state());
  await act(base, cookie, game, 'reveal');
  const { player } = await request(base, '/api/state', { token });
  assert.equal(player.points, 100);
  assert.equal(player.answer.speedBonus, 0);
  ({ game } = await state());
  await request(base, '/api/host/stage', {
    cookie, body: { gameId: game.id, revision: game.revision, action: 'reset' },
  });
  ({ game } = await state());
  assert.equal(game.speedBonusEnabled, false);
  await toggle(true);
  assert.equal((await state()).game.speedBonusEnabled, true);
});
