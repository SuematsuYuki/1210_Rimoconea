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
  await act(fixture.base, cookie, game, 'open');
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
