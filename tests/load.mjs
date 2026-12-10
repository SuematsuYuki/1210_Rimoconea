import assert from 'node:assert/strict';
import { once } from 'node:events';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { io } from 'socket.io-client';
import { act, cleanupFixture, fixtureConfig, login, newToken, openFixture, request } from './harness.mjs';

const { values } = parseArgs({
  options: {
    players: { type: 'string', default: '50' },
    minutes: { type: 'string', default: '0' },
    url: { type: 'string' },
    'allow-remote': { type: 'boolean' },
    'max-p95-ms': { type: 'string', default: '5000' },
  },
});
const playerCount = Number(values.players);
const duration = Number(values.minutes) * 60_000;
const maxP95 = Number(values['max-p95-ms']);
assert.ok(Number.isInteger(playerCount) && playerCount >= 1 && playerCount <= 100);
assert.ok(Number.isFinite(duration) && duration >= 0);
assert.ok(Number.isFinite(maxP95) && maxP95 > 0);

const external = values.url ? new URL(values.url) : null;
if (external) {
  assert.ok(external.protocol === 'https:' || (
    external.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(external.hostname)),
  'HTTPS is required for a remote fixture');
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(external.hostname) || values['allow-remote'],
    'Use --allow-remote only for an isolated staging service');
  assert.ok(process.env.HOST_PASSWORD, 'Set HOST_PASSWORD for the existing test service');
}
const config = external ? null : await fixtureConfig();
const players = Array.from({ length: playerCount }, (_, index) => ({
  token: newToken(),
  nickname: '負荷試験 ' + (index + 1),
  choice: ['A', 'B', 'C', 'D'][index % 4],
  points: 0,
  socket: null,
  reading: null,
  refreshAgain: false,
  readCount: 0,
  connections: 0,
  updates: 0,
  id: null,
}));
let fixture;
let periodic;
let closing = false;
const readErrors = [];
const timings = [];
let totalAnswers = 0;
let socketUpdates = 0;
let stateReads = 0;

try {
  fixture = config ? await openFixture(config) : null;
  const base = external?.origin ?? fixture.base;
  const cookie = external ? await login(base, process.env.HOST_PASSWORD) : await login(base);
  const getState = () => request(base, '/api/state');
  let game = (await getState()).game;
  assert.equal(game.phase, 'WAITING', 'Start with an unused game in a test database');
  assert.equal(game.playerCount, 0, 'Use an empty staging lobby');
  const started = performance.now();

  function refresh(player) {
    if (closing) return;
    if (player.reading) { player.refreshAgain = true; return; }
    player.reading = (async () => {
      do {
        player.refreshAgain = false;
        try {
          const expectedId = player.id;
          const snapshot = await request(base, '/api/state', { token: player.token });
          if (expectedId) assert.equal(snapshot.player?.id, expectedId);
          player.readCount++;
          stateReads++;
        } catch (error) {
          readErrors.push(error);
        }
      } while (player.refreshAgain && !closing);
    })().finally(() => { player.reading = null; });
  }

  await Promise.all(players.map(async (player, index) => {
    const socket = io(base, {
      autoConnect: false, reconnectionDelay: 100, reconnectionDelayMax: 600,
      ...(index % 2 === 0 ? { transports: ['websocket'] } : {}),
    });
    player.socket = socket;
    socket.on('connect', () => { player.connections++; refresh(player); });
    socket.on('changed', () => { player.updates++; socketUpdates++; refresh(player); });
    const ready = once(socket, 'connect', { signal: AbortSignal.timeout(20_000) });
    socket.connect();
    await ready;
  }));
  await Promise.all(players.map(async (player) => {
    const joined = await request(base, '/api/player/join', {
      token: player.token, body: { gameId: game.id, nickname: player.nickname },
    });
    player.id = joined.id;
  }));
  periodic = setInterval(() => players.forEach(refresh), 5_000);
  game = (await getState()).game;
  assert.equal(game.playerCount, playerCount);
  console.info(`connected: ${players.length}; duration target: ${values.minutes} min`);

  async function move(action) {
    await act(base, cookie, game, action);
    game = (await getState()).game;
  }

  const questionCount = game.questionCount;
  for (let round = 1; round <= questionCount; round++) {
    await move(round === 1 ? 'start' : 'next');
    await move('open');
    const question = game.question;
    const pending = players.map(async (player) => {
      const before = performance.now();
      const data = { gameId: game.id, questionId: question.id, choice: player.choice };
      const result = await request(base, '/api/player/answer', { token: player.token, body: data });
      assert.deepEqual(result, { questionId: question.id, choice: player.choice });
      timings.push(performance.now() - before);
      totalAnswers++;
    });
    await Promise.all(pending);
    assert.equal((await getState()).game.answeredCount, playerCount);
    if (round === Math.ceil(questionCount / 2)) {
      await Promise.all(players.filter((_, index) => index % 10 === 0).map(async (player) => {
        const restored = once(player.socket, 'connect', { signal: AbortSignal.timeout(12_000) });
        player.socket.io.engine.close();
        await restored;
        const snapshot = await request(base, '/api/state', { token: player.token });
        assert.equal(snapshot.player.answer.choice, player.choice);
      }));
    }
    await move('close');
    await move('reveal');
    await Promise.all(players.map(async (player) => {
      const result = (await request(base, '/api/state', { token: player.token })).player.answer;
      const correct = player.choice === game.reveal.correct;
      const bonus = result.speedBonus ?? 0;
      assert.equal(result.correct, correct);
      assert.ok(bonus >= 0 && bonus <= (correct && game.speedBonusEnabled ? Math.floor(question.points / 5) : 0));
      assert.equal(result.points, correct ? question.points + bonus : 0);
      player.points += result.points;
      assert.equal(game.rankings.find((entry) => entry.id === player.id)?.points, player.points);
    }));
    console.info(`round ${round}/${questionCount}: ${playerCount} answers; elapsed ${Math.round((performance.now() - started) / 1000)}s`);
    const wait = started + duration * round / questionCount - performance.now();
    if (wait > 0) await delay(wait);
    assert.deepEqual(readErrors, []);
  }
  await move('finish');
  assert.equal(game.phase, 'FINISHED');
  assert.ok(players.every((player) => player.socket.connected && player.updates > 0 && player.readCount > 0));
  assert.ok(players.some((player) => player.connections > 1));
  const csv = await request(base, `/api/host/games/${game.id}/answers.csv`, { cookie, raw: true });
  assert.equal((await csv.text()).trim().split('\r\n').length, playerCount * questionCount + 1);
  const sorted = timings.sort((a, b) => a - b);
  const p95 = Math.round(sorted[Math.ceil(sorted.length * 0.95) - 1]);
  assert.ok(p95 <= maxP95, `p95 ${p95}ms exceeds ${maxP95}ms`);
  console.info(JSON.stringify({
    players: playerCount, totalAnswers, errors: readErrors.length,
    p95Ms: p95, maxMs: Math.round(sorted.at(-1)), stateReads, socketUpdates,
    elapsedSeconds: Math.round((performance.now() - started) / 1000),
  }));
} finally {
  closing = true;
  clearInterval(periodic);
  for (const player of players) player.socket?.disconnect();
  await Promise.all(players.map((player) => player.reading));
  await fixture?.app.close();
  if (config) await cleanupFixture(config);
}
