import assert from 'node:assert/strict';
import { test } from 'node:test';
import { act, fixtureConfig, login, newToken, openFixture, request } from './harness.mjs';

test('途中参加は出題中・回答受付中・締切後・発表後に可能で、保存済みの回答を引き継ぐ', async (t) => {
  const config = await fixtureConfig({ LOCAL_DATA_DIR: 'memory://' });
  const { app, base } = await openFixture(config);
  t.after(() => app.close());
  const cookie = await login(base);
  const state = (token) => request(base, '/api/state', { token });
  let { game } = await state();
  const move = async (action) => {
    await act(base, cookie, game, action);
    ({ game } = await state());
  };
  const join = (token, nickname) => request(base, '/api/player/join', { token, body: { gameId: game.id, nickname } });
  const submit = (token, choice, status = 200) => request(base, '/api/player/answer', {
    token, body: { gameId: game.id, questionId: game.question.id, choice }, status,
  });

  await move('start');
  await join(newToken(), '出題中の参加者');
  await move('open');
  const alice = newToken();
  const firstRegistration = await join(alice, '回答受付中の参加者');
  await submit(alice, 'B');
  assert.deepEqual(await join(alice, '同じブラウザから再入場'), firstRegistration);
  assert.equal((await state(alice)).player.answer.choice, 'B');
  assert.equal((await state()).game.playerCount, 2);

  await move('close');
  const bob = newToken();
  await join(bob, '締切後の参加者');
  await submit(bob, 'B', 409);
  await move('reveal');
  const carol = newToken();
  await join(carol, '発表後の参加者');
  const result = (await state(alice)).player;
  assert.ok(result.answer.speedBonus > 0);
  assert.equal(result.points, 100 + result.answer.speedBonus);
  assert.equal((await state(bob)).player.points, 0);
  assert.equal((await state(carol)).player.answer, null);
  assert.equal((await state()).game.playerCount, 4);
  await move('next');
  await move('open');
  await submit(bob, 'A');
  await submit(carol, 'A');
  assert.equal((await state()).game.answeredCount, 2);
  assert.equal((await state(alice)).player.points, result.points);
});
