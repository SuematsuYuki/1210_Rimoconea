import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, devices, webkit } from '../.local/browser-tools/node_modules/playwright/index.mjs';
import { cleanupFixture, fixtureConfig, openFixture, password } from './harness.mjs';

const config = await fixtureConfig({ LOCAL_DATA_DIR: 'memory://' });
const { app, base } = await openFixture(config);
const browsers = [];
const errors = [];
const screenshotDir = '.local/screenshots';

async function checkWidth(page) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    'page must fit viewport without horizontal scrolling');
}

function watch(page) {
  page.setDefaultTimeout(12_000);
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && /content security policy/i.test(message.text())) errors.push(message.text());
  });
}

try {
  await mkdir(screenshotDir, { recursive: true });
  const chrome = await chromium.launch(process.env.RIMO_CHROME_CHANNEL ?
    { channel: process.env.RIMO_CHROME_CHANNEL } : {});
  browsers.push(chrome);
  const safari = await webkit.launch();
  browsers.push(safari);
  const desktop = await chrome.newContext({ viewport: { width: 1440, height: 900 } });
  const android = await chrome.newContext(devices['Pixel 7']);
  const iphone = await safari.newContext(devices['iPhone 13']);
  const [host, screen, alice, bob] = await Promise.all([
    desktop.newPage(), desktop.newPage(), iphone.newPage(), android.newPage(),
  ]);
  [host, screen, alice, bob].forEach(watch);
  await Promise.all([host.goto(base + '/host'), screen.goto(base + '/screen'), alice.goto(base), bob.goto(base)]);
  const qr = screen.getByRole('img', { name: '参加用QRコード' });
  await qr.waitFor();
  assert.ok((await qr.boundingBox()).width > 230);
  await screen.screenshot({ path: screenshotDir + '/screen-lobby.png' });
  await alice.getByLabel('ニックネーム').fill('WebKit テスト');
  await bob.getByLabel('ニックネーム').fill('Chromium テスト');
  await checkWidth(alice);
  await alice.screenshot({ path: screenshotDir + '/player-lobby.png' });
  await Promise.all([alice, bob].map((page) => page.getByRole('button', { name: 'ゲームに参加する' }).click()));
  await Promise.all([alice, bob].map((page) => page.getByText('参加が完了しました', { exact: true }).waitFor()));
  await host.getByLabel('管理者パスワード').fill(password);
  await host.getByRole('button', { name: 'ログイン' }).click();
  await host.getByRole('button', { name: 'ゲームを開始して第1問を出題' }).click();
  await host.getByRole('button', { name: '回答受付を開始' }).click();
  await alice.getByRole('button', { name: 'B アルミニウム' }).click();
  await bob.getByRole('button', { name: 'A 銅' }).click();
  await checkWidth(alice);
  await alice.screenshot({ path: screenshotDir + '/player-answer.png' });
  await Promise.all([alice, bob].map((page) => page.getByRole('button', { name: 'ファイナルアンサー' }).click()));
  await alice.getByText('回答 B を受け付けました。', { exact: true }).waitFor();
  await bob.getByText('回答 A を受け付けました。', { exact: true }).waitFor();
  await iphone.setOffline(true);
  await delay(1_000);
  await iphone.setOffline(false);
  await alice.reload();
  await alice.getByText('回答 B を受け付けました。', { exact: true }).waitFor();
  await host.getByRole('button', { name: '回答受付を締め切る' }).click();
  await host.getByRole('button', { name: '正解を発表' }).click();
  await screen.getByText('正解は', { exact: false }).waitFor();
  await alice.locator('.answer-result.correct').getByText('正解', { exact: true }).waitFor();
  await bob.locator('.answer-result.wrong').getByText('不正解', { exact: true }).waitFor();
  assert.match(await alice.locator('.score').textContent(), /100/);
  assert.match(await bob.locator('.score').textContent(), /0/);
  await checkWidth(screen);
  await checkWidth(bob);
  await screen.screenshot({ path: screenshotDir + '/screen-reveal.png', animations: 'disabled' });
  await host.screenshot({ path: screenshotDir + '/host-progress.png', fullPage: true, animations: 'disabled' });
  assert.deepEqual(errors, []);
  console.info('Browser smoke passed: Chromium desktop/Android viewport, WebKit iPhone viewport, QR, join, answer, reload, reveal');
} catch (error) {
  if (errors.length) console.error('Browser errors:', errors);
  throw error;
} finally {
  await Promise.all(browsers.map((browser) => browser.close()));
  await app.close();
  await cleanupFixture(config);
}
