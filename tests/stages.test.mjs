import assert from 'node:assert/strict';
import { test } from 'node:test';
import { act, cleanupFixture, fixtureConfig, login, newToken, openFixture, request } from './harness.mjs';

test('問題編集、やり直し、登壇者のファイナルと個人戦復帰', async (t) => {
  const config = await fixtureConfig({ LOCAL_DATA_DIR: 'memory://' });
  const { app, base } = await openFixture(config);
  t.after(() => app.close());
  const cookie = await login(base);
  const players = Array.from({ length: 4 }, (_, index) => ({ token: newToken(), name: '参加者' + (index + 1) }));
  const state = () => request(base, '/api/state');
  const active = async () => (await state()).game;
  let game = await active();
  const stage = (action, finalistId, status = 200) => request(base, '/api/host/stage', {
    cookie, body: { gameId: game.id, revision: game.revision, action, finalistId }, status,
  });
  const editor = (target) => request(base, '/api/host/questions?target=' + target, { cookie });
  const save = (edit, target, questions, status = 200) => request(base, '/api/host/questions', {
    cookie, body: { gameId: edit.gameId, version: edit.version, target, questions }, status,
  });
  const move = async (action) => {
    await act(base, cookie, game, action);
    game = await active();
  };

  const initial = game.id;
  await stage('final');
  game = await active();
  const unassignedFinal = game.id;
  assert.equal(game.stage, 'FINAL');
  assert.equal(game.finalist, null);
  assert.equal(game.playerCount, 0);
  await act(base, cookie, game, 'start', 409);
  assert.equal((await active()).phase, 'WAITING');
  await stage('individual');
  game = await active();
  assert.equal(game.id, initial);
  assert.equal(game.phase, 'WAITING');
  await stage('final');
  game = await active();
  assert.equal(game.id, unassignedFinal);
  assert.equal(game.phase, 'WAITING');
  await stage('individual');
  game = await active();

  await request(base, '/api/host/questions?target=current', { status: 401 });
  const original = await editor('current');
  const currentQuestions = [{ ...original.questions[0], text: '編集した第1問' }, original.questions[1]];
  await save(original, 'current', currentQuestions);
  await save(original, 'current', currentQuestions, 409);
  const draft = await editor('final');
  const final = [{ ...draft.questions[0], text: '登壇者への質問', correct: 'A', points: 250 }];
  await save(draft, 'final', final);
  for (const player of players) await request(base, '/api/player/join', {
    token: player.token, body: { gameId: game.id, nickname: player.name },
  });
  await move('start');
  assert.equal(game.question.text, '編集した第1問');
  assert.equal(game.question.correct, undefined);
  assert.equal(game.questionCount, 2);
  const running = await editor('current');
  await save(running, 'current', currentQuestions, 409);
  const old = game;
  const firstAnswer = () => ({ gameId: game.id, questionId: game.question.id, choice: 'B' });
  await request(base, '/api/player/answer', { token: players[0].token, body: firstAnswer() });
  await stage('reset');
  game = await active();
  assert.notEqual(game.id, old.id);
  assert.equal(game.playerCount, 4);
  assert.equal(game.phase, 'WAITING');
  const restoredPlayer = (await request(base, '/api/state', { token: players[0].token })).player;
  assert.equal(restoredPlayer.nickname, players[0].name);
  assert.equal(restoredPlayer.answer, null);
  const previous = await request(base, '/api/host/games/' + old.id + '/answers.csv', { cookie, raw: true });
  assert.match(await previous.text(), /参加者1/);
  assert.equal((await request(base, '/api/host/state', { cookie })).host.history.find((event) => event.id === old.id).archived, true);

  await move('start');
  assert.notEqual(game.question.id, old.question.id);
  assert.equal(game.question.text, '編集した第1問');
  const individualAnswer = firstAnswer();
  await request(base, '/api/player/answer', { token: players[0].token, body: individualAnswer });
  const ranking = (await request(base, '/api/host/state', { cookie })).host.players;
  await stage('final', ranking[0].id);
  const pausedFinal = await active();
  assert.equal(pausedFinal.stage, 'FINAL');
  game = pausedFinal;
  await stage('individual');
  game = await active();
  assert.equal(game.id, individualAnswer.gameId);
  assert.equal(game.phase, 'QUESTION_OPEN');
  assert.equal(game.answeredCount, 1);
  await move('close');
  await move('reveal');
  const individual = game;
  assert.equal(individual.rankings[0].nickname, players[0].name);
  await stage('final', individual.rankings[3].id, 409);
  await stage('final', individual.rankings[0].id);
  game = await active();
  assert.equal(game.stage, 'FINAL');
  assert.equal(game.speedBonusEnabled, false);
  assert.equal(game.finalist.nickname, players[0].name);
  assert.equal(game.playerCount, 1);
  assert.equal((await request(base, '/api/state', { token: players[1].token })).player.canAnswer, false);
  await move('start');
  assert.equal(game.question.text, '登壇者への質問');
  const finalAnswer = { gameId: game.id, questionId: game.question.id, choice: 'A' };
  const visitor = newToken();
  await request(base, '/api/player/join', { token: visitor, body: { gameId: game.id, nickname: '会場の来場者' }, status: 403 });
  const spectator = await request(base, '/api/state', { token: visitor });
  assert.equal(spectator.player, null);
  assert.equal(spectator.game.playerCount, 1);
  await request(base, '/api/player/answer', { token: visitor, body: finalAnswer, status: 403 });
  const lifeline = (kind) => request(base, '/api/host/lifeline', {
    cookie, body: { gameId: game.id, revision: game.revision, kind },
  });
  await stage('clearPlayers', undefined, 409);
  await request(base, '/api/player/vote', { token: players[1].token, body: finalAnswer, status: 409 });
  await lifeline('narrow');
  await lifeline('audience');
  assert.deepEqual(new Set((await active()).lifelines.used), new Set(['narrow', 'audience']));
  assert.equal((await request(base, '/api/state', { token: players[1].token })).player.canVote, true);
  await request(base, '/api/player/vote', { token: players[0].token, body: finalAnswer, status: 403 });
  await request(base, '/api/player/vote', { token: visitor, body: finalAnswer, status: 401 });
  await request(base, '/api/player/vote', { token: players[1].token, body: finalAnswer });
  assert.equal((await active()).answeredCount, 0);
  await lifeline('closeAudience');
  assert.equal((await active()).lifelines.audience.distribution.A.count, 1);
  await request(base, '/api/player/answer', { token: players[1].token, body: finalAnswer, status: 403 });
  await request(base, '/api/player/answer', { token: players[0].token, body: finalAnswer, status: 403 });
  await request(base, '/api/host/answer', { body: finalAnswer, status: 401 });
  await request(base, '/api/host/answer', { cookie, body: finalAnswer });
  await stage('individual');
  game = await active();
  assert.equal(game.id, individual.id);
  assert.equal(game.phase, 'ANSWER_REVEALED');
  assert.deepEqual(game.rankings, individual.rankings);
  await stage('final', individual.rankings[0].id);
  game = await active();
  assert.equal(game.id, finalAnswer.gameId);
  assert.equal(game.answeredCount, 1);
  await move('close');
  await move('reveal');
  await move('finish');
  assert.equal(game.rankings[0].points, 250);
  assert.equal(game.rankings.length, 1);
  assert.deepEqual((await request(base, '/api/host/state', { cookie })).host.finalTotals, {
    individual: individual.rankings[0].points, final: 250, combined: individual.rankings[0].points + 250,
  });
  assert.equal((await request(base, '/api/state', { token: players[0].token })).player.answer.speedBonus, 0);
  await stage('individual');
  game = await active();
  await stage('final', individual.rankings[0].id);
  game = await active();
  assert.equal(game.id, finalAnswer.gameId);
  assert.equal(game.phase, 'FINISHED');
  assert.equal(game.rankings[0].points, 250);
  await stage('individual');
  game = await active();
  const beforeClear = await editor('current');
  await stage('clearPlayers');
  game = await active();
  assert.notEqual(game.id, individual.id);
  assert.equal(game.phase, 'WAITING');
  assert.equal(game.playerCount, 0);
  assert.equal((await request(base, '/api/state', { token: players[0].token })).player, null);
  assert.deepEqual((await editor('current')).questions, beforeClear.questions);
  const archived = await request(base, `/api/host/games/${individual.id}/answers.csv`, { cookie, raw: true });
  assert.match(await archived.text(), /参加者1/);
});

test('ブラウザBGMのアップロードは司会者専用で、再起動後も音源が残る', async (t) => {
  const config = await fixtureConfig();
  let fixture = await openFixture(config);
  t.after(async () => {
    await fixture.app.close();
    await cleanupFixture(config);
  });
  const cookie = await login(fixture.base);
  const sample = Buffer.alloc(48);
  sample.write('RIFF', 0);
  sample.write('WAVE', 8);
  const upload = (auth, body) => fetch(fixture.base + '/api/host/bgm', {
    method: 'POST', headers: {
      ...(auth ? { Cookie: auth } : {}),
      'Content-Type': 'application/octet-stream',
      'X-Bgm-Name': encodeURIComponent('会場.wav'),
    }, body,
  });
  assert.equal((await upload(null, sample)).status, 401);
  assert.equal((await upload(cookie, Buffer.from('invalid format'))).status, 400);
  const response = await upload(cookie, sample);
  assert.equal(response.status, 200, response.status === 200 ? '' : await response.text());
  const track = await response.json();
  assert.equal(track.name, '会場.wav');

  await fixture.app.close();
  fixture = await openFixture(config);
  assert.deepEqual(await request(fixture.base, '/api/host/bgm', { cookie }), track);
  const download = await request(fixture.base, '/api/host/bgm/' + track.id, { cookie, raw: true });
  assert.equal(download.headers.get('content-type'), 'audio/wav');
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), sample);
  await request(fixture.base, '/api/host/bgm/remove', { cookie, body: {} });
  assert.equal(await request(fixture.base, '/api/host/bgm', { cookie }), null);
});

test('問題の上書き前と過去ゲームの問題を再起動後も復元でき、新規ゲームに保存済み問題を引き継ぐ', async (t) => {
  const config = await fixtureConfig();
  let fixture = await openFixture(config);
  t.after(async () => {
    await fixture.app.close();
    await cleanupFixture(config);
  });
  const cookie = await login(fixture.base);
  const get = (path, opts = {}) => request(fixture.base, path, { cookie, ...opts });
  const editor = (target) => get('/api/host/questions?target=' + target);
  const history = (target) => get('/api/host/questions/history?target=' + target);
  const restore = (target, entry) => get(`/api/host/questions/history/${entry.id}?target=${target}&kind=${entry.kind}`);
  const save = (draft, target, questions) => get('/api/host/questions', {
    body: { gameId: draft.gameId, version: draft.version, target, questions },
  });
  const original = await editor('current');
  const firstEdit = [{ ...original.questions[0], text: '### **保存した問題**\n- 1行目\n- 2行目' }];
  await save(original, 'current', firstEdit);
  const secondEdit = [{ ...firstEdit[0], text: '上書きした問題' }];
  await save(await editor('current'), 'current', secondEdit);
  const final = await editor('final');
  const finalEdit = [{ ...final.questions[0], text: '保存したファイナル' }];
  await save(final, 'final', finalEdit);
  await request(fixture.base, '/api/host/questions/history?target=current', { status: 401 });

  for (const action of ['start', 'close', 'reveal', 'finish', 'new']) {
    const { game } = await get('/api/state');
    await act(fixture.base, cookie, game, action);
  }
  assert.notEqual((await editor('current')).gameId, original.gameId);
  assert.deepEqual((await editor('current')).questions, secondEdit);
  assert.deepEqual((await editor('final')).questions, finalEdit);

  await fixture.app.close();
  fixture = await openFixture(config);
  const entries = await history('current');
  const previousGame = entries.find((entry) => entry.kind === 'game' && entry.id === original.gameId);
  assert.deepEqual((await restore('current', previousGame)).questions, secondEdit);
  const backups = entries.filter((entry) => entry.kind === 'backup');
  assert.equal(backups.length, 2);
  await request(fixture.base, `/api/host/questions/history/${backups[0].id}?target=current&kind=backup`, { status: 401 });
  await get(`/api/host/questions/history/${backups[0].id}?target=final&kind=backup`, { status: 404 });
  const recovered = (await restore('current', backups[0])).questions;
  assert.deepEqual(recovered, firstEdit);
  assert.deepEqual((await editor('current')).questions, secondEdit);
  await save(await editor('current'), 'current', recovered);
  assert.deepEqual((await editor('current')).questions, firstEdit);
  const previousFinal = (await history('final')).find((entry) => entry.kind === 'game' && entry.id === original.gameId);
  assert.deepEqual((await restore('final', previousFinal)).questions, finalEdit);
});
