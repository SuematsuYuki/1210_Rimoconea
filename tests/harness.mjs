import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { createQuizServer } from '../dist/server/app.js';
import { readConfig } from '../dist/server/config.js';

export const password = 'integration-local-password';
export const newToken = () => randomBytes(32).toString('hex');
const testRoot = resolve('.local', 'tests');

export async function fixtureConfig(overrides = {}) {
  let dataDirectory = 'memory://';
  if (overrides.LOCAL_DATA_DIR !== 'memory://') {
    await mkdir(testRoot, { recursive: true });
    dataDirectory = join(await mkdtemp(join(testRoot, 'rimoconea-')), 'pgdata');
  }
  return readConfig({
    PORT: '0',
    LOCAL_DATA_DIR: dataDirectory,
    HOST_PASSWORD: password,
    SESSION_SECRET: 'local-integration-configuration-only',
    QUESTION_FILE: 'tests/fixtures/sample-questions.json',
    ...overrides,
  });
}

export async function cleanupFixture(config) {
  if (config.LOCAL_DATA_DIR === 'memory://') return;
  const directory = dirname(resolve(config.LOCAL_DATA_DIR));
  assert.equal(dirname(directory), testRoot);
  assert.match(basename(directory), /^rimoconea-[a-zA-Z0-9]{6}$/);
  await rm(directory, { recursive: true, force: true });
}

export async function openFixture(config) {
  const app = await createQuizServer(config);
  try {
    const { port } = await app.listen();
    return { app, base: 'http://127.0.0.1:' + port };
  } catch (error) {
    await app.close();
    throw error;
  }
}

export async function request(base, path, { body, token, cookie, status = 200, origin, raw = false } = {}) {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  if (cookie) headers.Cookie = cookie;
  if (origin) headers.Origin = origin;
  const response = await fetch(new URL(path, base), {
    method: body ? 'POST' : 'GET',
    headers,
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(12_000),
  });
  if (response.status !== status) {
    assert.equal(response.status, status, path + ' → ' + await response.text());
  }
  if (raw) return response;
  return response.json();
}

export async function login(base, pass = password) {
  const response = await request(base, '/api/host/login', { body: { password: pass }, raw: true });
  const header = response.headers.get('set-cookie');
  assert.ok(header?.includes('HttpOnly'));
  assert.ok(header?.includes('SameSite=Strict'));
  await response.json();
  return header.split(';')[0];
}

export const act = (base, cookie, game, action, status = 200) =>
  request(base, '/api/host/action', { cookie, body: { action, gameId: game.id, revision: game.revision }, status });
