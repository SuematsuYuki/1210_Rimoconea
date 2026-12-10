import assert from 'node:assert/strict';
import { test } from 'node:test';
import { act, cleanupFixture, fixtureConfig, login, newToken, openFixture, request } from './harness.mjs';

test('司会者がライフラインを選び、投票と採点は独立して復元される', async (t) => {
  const config = await fixtureConfig();
  let fixture = await openFixture(config);
  t.after(async () => {
    await fixture.app.close();
    await cleanupFixture(config);
  });
  const cookie = await login(fixture.base);
  const token = newToken();
  const state = async () => (await request(fixture.base, '/api/state', { token })).game;
  let game = await state();
  await request(fixture.base, '/api/player/join', { token, body: { gameId: game.id, nickname: '来場者' } });
  const lifeline = (kind, options = {}, status = 200) => request(fixture.base, '/api/host/lifeline', {
    cookie, body: { gameId: game.id, revision: game.revision, kind, ...options }, status,
  });
  await lifeline('audience', {}, 409);
  await act(fixture.base, cookie, game, 'start');
  game = await state();
  await request(fixture.base, '/api/host/lifeline', {
    body: { gameId: game.id, revision: game.revision, kind: 'narrow' }, status: 401,
  });
  await lifeline('hint', {}, 400);
  await lifeline('hint', { hint: '軽さに注目' });
  await lifeline('narrow');
  await lifeline('narrow', {}, 409);
  game = await state();
  assert.equal(game.lifelines.hint, '軽さに注目');
  assert.equal(game.lifelines.eliminated.length, 2);
  assert.equal(new Set(game.lifelines.eliminated).size, 2);
  assert.ok(!game.lifelines.eliminated.includes('B'));
  assert.equal(game.reveal, null);
  await act(fixture.base, cookie, game, 'open');
  game = await state();
  await lifeline('audience');
  await act(fixture.base, cookie, game, 'close', 409);
  const vote = { gameId: game.id, questionId: game.question.id, choice: 'B' };
  await request(fixture.base, '/api/player/vote', { token, body: { ...vote, choice: game.lifelines.eliminated[0] }, status: 409 });
  await request(fixture.base, '/api/player/answer', { token, body: vote, status: 409 });
  await request(fixture.base, '/api/player/vote', { token, body: vote });
  await request(fixture.base, '/api/player/vote', { token, body: vote });
  assert.deepEqual((await state()).lifelines.audience, { open: true, count: 1, distribution: null });

  await fixture.app.close();
  fixture = await openFixture(config);
  const restored = await request(fixture.base, '/api/state', { token });
  assert.equal(restored.player.audienceVote, 'B');
  assert.equal(restored.player.points, 0);
  assert.equal(restored.game.answeredCount, 0);
  assert.equal(restored.game.lifelines.audience.open, true);
  await lifeline('closeAudience');
  assert.deepEqual((await state()).lifelines.audience.distribution.B, { count: 1, percentage: 100 });
  await request(fixture.base, '/api/player/answer', { token, body: { ...vote, choice: game.lifelines.eliminated[0] }, status: 409 });
  await request(fixture.base, '/api/player/answer', { token, body: vote });
  await act(fixture.base, cookie, game, 'close');
  game = await state();
  await act(fixture.base, cookie, game, 'reveal');
  game = await state();
  const result = await request(fixture.base, '/api/state', { token });
  assert.ok(result.player.answer.speedBonus > 0);
  assert.equal(game.rankings[0].points, 100 + result.player.answer.speedBonus);
  await act(fixture.base, cookie, game, 'next');
  game = await state();
  assert.deepEqual(game.lifelines.eliminated, []);
  assert.equal(game.lifelines.audience, null);
  assert.equal(game.lifelines.hint, null);
  assert.equal(game.lifelines.used.length, 3);
  await lifeline('audience', {}, 409);
});
