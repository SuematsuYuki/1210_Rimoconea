import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { act, cleanupFixture, fixtureConfig, login, newToken, request } from './harness.mjs';

function launch(config, port) {
  const env = {
    ...process.env,
    NODE_ENV: 'test',
    RENDER: '',
    PORT: String(port),
    BIND_ADDRESS: '127.0.0.1',
    HOST_PASSWORD: config.hostPassword,
    SESSION_SECRET: config.sessionSecret,
    LOCAL_DATA_DIR: config.LOCAL_DATA_DIR,
    QUESTION_FILE: config.QUESTION_FILE,
  };
  delete env.DATABASE_URL;
  delete env.PUBLIC_URL;
  const child = spawn(process.execPath, ['dist/server/index.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const output = createInterface({ input: child.stdout });
  let diagnostics = '';
  child.stderr.setEncoding('utf8').on('data', (text) => { diagnostics += text; });
  const ready = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => reject(new Error(`Server exited (${code ?? signal}): ${diagnostics}`)));
    output.on('line', (line) => {
      const match = line.match(/port: (\d+)/);
      if (match) resolve(`http://127.0.0.1:${match[1]}`);
    });
  });
  return { child, ready };
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  const exited = once(child, 'exit', { signal: AbortSignal.timeout(10_000) });
  child.kill('SIGKILL');
  await exited;
}

test('回答確定の直後にプロセスを強制終了しても、状態と回答を復元できる', { timeout: 30_000 }, async (t) => {
  const config = await fixtureConfig();
  let processInstance = launch(config, 0);
  t.after(async () => {
    await stop(processInstance.child);
    await cleanupFixture(config);
  });
  const base = await processInstance.ready;
  const cookie = await login(base);
  const token = newToken();
  let { game } = await request(base, '/api/state');
  const player = await request(base, '/api/player/join', { token, body: { gameId: game.id, nickname: '再起動テスト' } });
  await act(base, cookie, game, 'start');
  ({ game } = await request(base, '/api/state'));
  await act(base, cookie, game, 'open');
  const body = { gameId: game.id, questionId: game.question.id, choice: 'B' };
  await request(base, '/api/player/answer', { token, body });
  await stop(processInstance.child);

  processInstance = launch(config, Number(new URL(base).port));
  const restarted = await processInstance.ready;
  const state = await request(restarted, '/api/state', { token });
  assert.equal(state.game.id, game.id);
  assert.equal(state.game.phase, 'QUESTION_OPEN');
  assert.equal(state.game.answeredCount, 1);
  assert.equal(state.player.id, player.id);
  assert.equal(state.player.answer.choice, 'B');
  await request(restarted, '/api/player/answer', { token, body: { ...body, choice: 'C' }, status: 409 });
});
