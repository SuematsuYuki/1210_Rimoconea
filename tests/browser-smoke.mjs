import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, devices, webkit } from '../.local/browser-tools/node_modules/playwright/index.mjs';
import { cleanupFixture, fixtureConfig, newToken, openFixture, password, request } from './harness.mjs';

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

function sampleWav() {
  const sampleRate = 8_000;
  const dataLength = sampleRate * 2;
  const wav = Buffer.alloc(44 + dataLength);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(dataLength, 40);
  for (let i = 0; i < sampleRate; i++) wav.writeInt16LE(Math.round(5000 * Math.sin(2 * Math.PI * 220 * i / sampleRate)), 44 + i * 2);
  return { name: 'test-bgm.wav', mimeType: 'audio/wav', buffer: wav };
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
  await host.addInitScript(() => {
    const meters = [];
    const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (destination, ...args) {
      if (destination instanceof AudioDestinationNode) {
        const meter = this.context.createAnalyser();
        connect.call(this, meter);
        meters.push(meter);
      }
      return connect.call(this, destination, ...args);
    };
    window.venueSignalLevels = () => meters.map((meter) => {
      const samples = new Float32Array(meter.fftSize);
      meter.getFloatTimeDomainData(samples);
      return Math.max(...samples.map(Math.abs));
    });
  });
  await Promise.all([host.goto(base + '/host'), screen.goto(base + '/screen'), alice.goto(base), bob.goto(base)]);
  const qr = screen.getByRole('img', { name: '参加用QRコード' });
  await qr.waitFor();
  assert.ok((await qr.boundingBox()).width > 230);
  await screen.screenshot({ path: screenshotDir + '/screen-lobby.png' });
  await alice.getByLabel('ニックネーム').fill('WebKit テスト');
  await checkWidth(alice);
  await alice.screenshot({ path: screenshotDir + '/player-lobby.png' });
  await alice.getByRole('button', { name: 'ゲームに参加する' }).click();
  await alice.getByText('参加が完了しました', { exact: true }).waitFor();
  await host.getByLabel('管理者パスワード').fill(password);
  await host.getByRole('button', { name: 'ログイン' }).click();
  await host.getByRole('button', { name: 'ファイナル画面を確認' }).click();
  await screen.getByRole('heading', { name: '登壇者の選出をお待ちください' }).waitFor();
  assert.equal(await host.getByRole('button', { name: 'ゲームを開始して第1問を出題' }).count(), 0);
  await alice.getByText('会場スクリーンをご覧ください。', { exact: true }).waitFor();
  await host.getByRole('button', { name: '個人戦に戻る' }).click();
  await qr.waitFor();
  await host.getByText('現在のステージの問題を編集', { exact: true }).click();
  await host.getByLabel('問題文', { exact: true }).fill('# 編集テスト：**1円玉**の主な材料は何でしょう？\n\n- 日本の硬貨\n- *素材*に注目');
  await host.getByLabel('問題文', { exact: true }).evaluate((input) => {
    const start = input.value.indexOf('日本の硬貨');
    input.setSelectionRange(start, start + '日本の硬貨'.length);
  });
  await host.getByRole('button', { name: 'ハイライト', exact: true }).click();
  await host.locator('.question-preview mark').getByText('日本の硬貨', { exact: true }).waitFor();
  await host.getByLabel('選択肢 B', { exact: true }).fill('**アルミニウム**');
  await host.getByLabel('解説', { exact: true }).fill('**軽い金属**です。\n\n- 硬貨の素材です。');
  const png = await request(base, '/api/public/qr.png', { raw: true });
  const imageFile = { name: 'quiz-test.png', mimeType: 'image/png', buffer: Buffer.from(await png.arrayBuffer()) };
  const imageFields = [
    ['問題文', '硬貨の問題の画像'],
    ['選択肢 B', 'アルミニウムの参考画像'],
    ['選択肢 C', '画像だけの選択肢'],
  ];
  await host.getByLabel('選択肢 C', { exact: true }).fill('');
  for (const [label, description] of imageFields) {
    await host.getByLabel(label + 'の画像', { exact: true }).setInputFiles(imageFile);
    await host.getByLabel(label + 'の画像の説明', { exact: true }).fill(description);
    await host.locator('.question-preview').getByRole('img', { name: description }).evaluate((img) => img.decode());
  }
  await host.locator('.question-preview h1 strong').getByText('1円玉', { exact: true }).waitFor();
  await host.locator('.question-preview li em').getByText('素材', { exact: true }).waitFor();
  await host.getByLabel('問題を選択').selectOption('2');
  for (let i = 0; i < 8; i++) await host.getByRole('button', { name: '下書きから削除' }).click();
  await host.getByRole('button', { name: '問題を保存' }).click();
  await host.getByText('問題を保存しました。', { exact: true }).waitFor();
  const download = host.waitForEvent('download');
  await host.getByRole('button', { name: 'JSONを書き出す' }).click();
  const exported = await download;
  assert.equal(exported.suggestedFilename(), 'rimoconea-current-questions.json');
  const json = [];
  for await (const chunk of await exported.createReadStream()) json.push(chunk);
  const [exportedQuestion] = JSON.parse(Buffer.concat(json).toString());
  assert.match(exportedQuestion.text, /\*\*1円玉\*\*/);
  assert.equal(exportedQuestion.images.C.alt, '画像だけの選択肢');
  assert.equal(exportedQuestion.options.C, '');
  await request(base, '/api/question-images/' + exportedQuestion.images.prompt.id, { status: 404 });
  await host.getByRole('button', { name: '問題の履歴を探す' }).click();
  await host.getByLabel('復元する問題セット').locator('option').nth(1).waitFor({ state: 'attached' });
  await host.getByLabel('復元する問題セット').selectOption({ index: 1 });
  await host.getByRole('button', { name: '履歴を下書きに読み込む' }).click();
  await host.getByText('下書きに読み込みました。「問題を保存」で反映できます。', { exact: true }).waitFor();
  host.once('dialog', (dialog) => dialog.accept());
  await host.getByLabel('JSONを下書きに読み込む').setInputFiles({
    name: exported.suggestedFilename(), mimeType: 'application/json', buffer: Buffer.concat(json),
  });
  await host.locator('.question-preview h1 strong').getByText('1円玉', { exact: true }).waitFor();
  await host.getByText('現在のステージの問題を編集', { exact: true }).click();
  await host.getByRole('button', { name: 'この端末で会場音声を出す' }).click();
  await host.getByText('BGMを再生中', { exact: true }).waitFor();
  await host.waitForFunction(() => window.venueSignalLevels()[0] > 0.005);
  await host.getByRole('slider').press('ArrowRight');
  await host.getByRole('button', { name: '音量を反映' }).click();
  await host.getByText('36%', { exact: true }).waitFor();
  await host.getByText('BGM音源', { exact: true }).click();
  await host.getByLabel('音声ファイルを選択').setInputFiles(sampleWav());
  await host.getByText('test-bgm.wav', { exact: true }).waitFor();
  await host.reload();
  await host.getByRole('button', { name: 'この端末で会場音声を出す' }).click();
  await host.waitForFunction(() => window.venueSignalLevels()[0] > 0.005);
  await host.getByText('BGM音源', { exact: true }).click();
  await host.getByText('test-bgm.wav', { exact: true }).waitFor();
  await host.getByRole('button', { name: '内蔵BGMに戻す' }).click();
  await host.getByText('内蔵BGM', { exact: true }).waitFor();
  await host.getByText('BGM音源', { exact: true }).click();
  await host.getByRole('button', { name: 'BGMを止める' }).click();
  await host.getByText('音声停止中', { exact: true }).waitFor();
  await host.getByRole('button', { name: 'BGMを流す' }).click();
  await host.getByText('BGMを再生中', { exact: true }).waitFor();
  assert.equal(await alice.getByRole('button', { name: 'この端末で会場音声を出す' }).count(), 0);
  assert.equal(await screen.getByRole('button').count(), 0);
  await host.getByRole('button', { name: 'ゲームを開始して第1問を出題' }).click();
  await screen.getByRole('heading', { name: '編集テスト：1円玉の主な材料は何でしょう？' }).waitFor();
  await screen.locator('h1 strong').getByText('1円玉', { exact: true }).waitFor();
  await screen.locator('mark').getByText('日本の硬貨', { exact: true }).waitFor();
  await screen.locator('.option strong').getByText('アルミニウム', { exact: true }).waitFor();
  await alice.locator('.question-copy li em').getByText('素材', { exact: true }).waitFor();
  for (const page of [alice, screen]) {
    for (const [, description] of imageFields) {
      const image = page.getByRole('img', { name: description, exact: true });
      await image.evaluate((img) => img.decode());
    }
    await checkWidth(page);
  }
  await host.getByLabel('ヒントの文章').fill('持つと軽く感じる金属です。');
  await host.getByRole('button', { name: 'ヒント公開', exact: true }).click();
  await screen.getByText('持つと軽く感じる金属です。', { exact: true }).waitFor();
  await host.getByRole('button', { name: '会場投票', exact: true }).click();
  await alice.getByRole('button', { name: '会場投票に送信' }).waitFor();
  await alice.getByRole('button', { name: 'B アルミニウム' }).click();
  await alice.getByRole('button', { name: '会場投票に送信' }).click();
  await alice.getByText('投票 B を受け付けました。', { exact: true }).waitFor();
  await host.getByRole('button', { name: '投票を締め切る（1票）' }).click();
  await screen.getByRole('heading', { name: '会場投票の結果 （1票）' }).waitFor();
  assert.equal(await screen.getByRole('button').count(), 0);
  await bob.locator('.phase-question_open').waitFor();
  await bob.getByLabel('ニックネーム').fill('Chromium テスト');
  await bob.getByRole('button', { name: 'ゲームに参加する' }).click();
  const { game } = await request(base, '/api/state');
  for (let i = 1; i <= 9; i++) {
    await request(base, '/api/player/join', { token: newToken(), body: { gameId: game.id, nickname: '追加参加者' + i } });
  }
  await alice.getByRole('button', { name: 'B アルミニウム' }).click();
  await bob.getByRole('button', { name: 'A 銅' }).click();
  await checkWidth(alice);
  await alice.screenshot({ path: screenshotDir + '/player-answer.png' });
  await Promise.all([alice, bob].map((page) => page.getByRole('button', { name: 'ファイナルアンサー' }).click()));
  await alice.getByText('回答 B を受け付けました。', { exact: true }).waitFor();
  await bob.getByText('回答 A を受け付けました。', { exact: true }).waitFor();
  const bobReopened = await android.newPage();
  watch(bobReopened);
  await bobReopened.goto(base);
  await bobReopened.getByText('回答 A を受け付けました。', { exact: true }).waitFor();
  await bobReopened.close();
  await iphone.setOffline(true);
  await delay(1_000);
  await iphone.setOffline(false);
  await alice.reload();
  await alice.getByText('回答 B を受け付けました。', { exact: true }).waitFor();
  await host.getByRole('button', { name: '回答受付を締め切る' }).click();
  await host.getByRole('button', { name: '心音を鳴らす' }).click();
  await host.getByText('心音を再生中', { exact: true }).waitFor();
  await host.waitForFunction(() => window.venueSignalLevels()[1] > 0.03);
  await host.getByRole('button', { name: '正解を発表' }).click();
  await host.getByText('BGMを再生中', { exact: true }).waitFor();
  await host.waitForFunction(() => window.venueSignalLevels()[1] < 0.0001);
  await screen.getByText('正解は', { exact: false }).waitFor();
  await alice.locator('.answer-result.correct').getByText('正解', { exact: true }).waitFor();
  await alice.getByRole('heading', { name: '現在のランキング TOP 10' }).waitFor();
  assert.equal(await alice.locator('.ranking li').count(), 10);
  assert.equal(await alice.locator('.ranking li.my-rank .rank-name').textContent(), 'WebKit テスト');
  await bob.locator('.answer-result.wrong').getByText('不正解', { exact: true }).waitFor();
  const speedPoints = alice.locator('.speed-points');
  await speedPoints.waitFor();
  const bonus = Number((await speedPoints.textContent()).match(/\+(\d+)/)[1]);
  assert.ok(bonus > 0 && bonus <= 20);
  assert.match(await alice.locator('.score').textContent(), new RegExp(String(100 + bonus)));
  assert.match(await bob.locator('.score').textContent(), /0/);
  await checkWidth(screen);
  await checkWidth(bob);
  await screen.screenshot({ path: screenshotDir + '/screen-reveal.png', animations: 'disabled' });
  await host.screenshot({ path: screenshotDir + '/host-progress.png', fullPage: true, animations: 'disabled' });
  await host.getByRole('button', { name: '次の問題を出題' }).click();
  await alice.getByRole('heading', { name: '現在のランキング TOP 10' }).waitFor();
  await host.getByRole('button', { name: '2択に絞る', exact: true }).click();
  await screen.locator('.option.eliminated').nth(1).waitFor();
  assert.equal(await screen.locator('.option.eliminated').count(), 2);
  assert.equal(await screen.getByRole('button').count(), 0);
  await alice.getByRole('button', { name: 'A 琵琶湖' }).click();
  await alice.getByRole('button', { name: 'ファイナルアンサー' }).click();
  await alice.getByText('回答 A を受け付けました。', { exact: true }).waitFor();
  await host.getByRole('button', { name: '回答受付を締め切る' }).click();
  await host.getByRole('button', { name: '正解を発表' }).click();
  const currentStandings = host.getByRole('region', { name: '現在の順位' });
  await currentStandings.getByText('総合点', { exact: true }).waitFor();
  await currentStandings.locator('.ranking li').first().getByText('WebKit テスト', { exact: true }).waitFor();
  await host.getByLabel('登壇者を選ぶ').selectOption({ index: 1 });
  await host.getByRole('button', { name: 'ファイナルへ進む・再開' }).click();
  await screen.locator('.finalist-banner').getByText('WebKit テスト', { exact: true }).waitFor();
  await host.getByRole('button', { name: 'ゲームを開始して第1問を出題' }).click();
  for (const page of [alice, bob]) {
    await page.getByText('会場スクリーンをご覧ください。', { exact: true }).waitFor();
    assert.equal(await page.locator('.question-heading, .options').count(), 0);
  }
  const answerControls = host.getByRole('region', { name: '登壇者の回答を入力' });
  assert.equal(await screen.getByRole('heading', { name: '回答済み' }).count(), 0);
  assert.equal(await host.getByRole('heading', { name: '回答分布' }).count(), 0);
  await screen.locator('[aria-label="50:50・未使用"]').waitFor();
  await host.getByRole('button', { name: '2択に絞る', exact: true }).click();
  await screen.locator('[aria-label="50:50・使用済み"] .final-lifeline-used').waitFor();
  await host.getByRole('button', { name: 'オーディエンス', exact: true }).click();
  await screen.locator('[aria-label="オーディエンス・使用済み"] .final-lifeline-used').waitFor();
  await alice.getByText('会場スクリーンをご覧ください。', { exact: true }).waitFor();
  await bob.getByRole('button', { name: 'B エクアドル', exact: true }).click();
  await bob.getByRole('button', { name: '会場投票に送信' }).click();
  await host.getByRole('button', { name: '投票を締め切る（1票）' }).click();
  await screen.getByRole('heading', { name: '会場投票の結果 （1票）' }).waitFor();
  await answerControls.getByRole('button', { name: 'B エクアドル', exact: true }).click();
  assert.equal(await host.getByRole('button', { name: 'B エクアドル', exact: true }).count(), 1);
  await host.getByRole('button', { name: '登壇者のファイナルアンサーを確定' }).click();
  await host.getByText('回答を受け付けました。', { exact: true }).waitFor();
  await host.getByRole('button', { name: '個人戦に戻る' }).click();
  await screen.getByRole('heading', { name: '日本で最も面積が大きい湖はどれでしょう？' }).waitFor();
  await alice.locator('.answer-result.correct').getByText('正解', { exact: true }).waitFor();
  await host.getByLabel('登壇者を選ぶ').selectOption({ index: 1 });
  await host.getByRole('button', { name: 'ファイナルへ進む・再開' }).click();
  await host.getByRole('heading', { name: '登壇者の回答を入力' }).waitFor();
  await host.getByText('回答を受け付けました。', { exact: true }).waitFor();
  const { game: finalGame } = await request(base, '/api/state');
  for (let order = finalGame.questionNumber; order <= finalGame.questionCount; order++) {
    await host.getByRole('button', { name: '回答受付を締め切る' }).click();
    await host.getByRole('button', { name: '正解を発表' }).click();
    if (order < finalGame.questionCount) await host.getByRole('button', { name: '次の問題を出題' }).click();
  }
  await screen.locator('.screen-question .reveal').waitFor();
  assert.equal(await screen.locator('.finale-banner').count(), 0);
  await host.getByRole('button', { name: 'ファイナルを終了して結果を表示' }).click();
  const finalistName = screen.getByRole('heading', { name: 'WebKit テスト', exact: true });
  await finalistName.waitFor();
  await screen.getByRole('img', { name: 'RIMOCONEA', exact: true }).evaluate((image) => image.decode());
  await screen.getByText('1,000 pt', { exact: true }).waitFor();
  await checkWidth(screen);
  await screen.screenshot({ path: screenshotDir + '/screen-finale.png', animations: 'disabled' });
  await screen.reload();
  await finalistName.waitFor();
  const finished = await request(base, '/api/state');
  const unassignedScreen = await desktop.newPage();
  await unassignedScreen.route('**/api/state', (route) => route.fulfill({
    json: { ...finished, game: { ...finished.game, finalist: null, rankings: [] } },
  }));
  await unassignedScreen.goto(base + '/screen');
  await unassignedScreen.getByRole('heading', { name: 'ファイナル終了', exact: true }).waitFor();
  assert.equal(await unassignedScreen.getByRole('heading', { name: '最終ランキング' }).count(), 0);
  await unassignedScreen.close();
  host.once('dialog', (dialog) => void dialog.accept());
  await host.getByRole('button', { name: '第1問からやり直す' }).click();
  await screen.getByRole('heading', { name: 'まもなくファイナル開始' }).waitFor();
  await screen.locator('[aria-label="50:50・未使用"]').waitFor();
  await screen.locator('[aria-label="オーディエンス・未使用"]').waitFor();
  await host.getByRole('button', { name: '個人戦に戻る' }).click();
  host.once('dialog', (dialog) => void dialog.accept());
  await host.getByRole('button', { name: '参加者をクリア' }).click();
  await alice.getByLabel('ニックネーム').waitFor();
  await screen.getByText('0 人が参加', { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.info('Browser smoke passed: late join, same-browser re-entry, edited questions, BGM, lifelines, stage switch, finale and replay');
} catch (error) {
  if (errors.length) console.error('Browser errors:', errors);
  throw error;
} finally {
  await Promise.all(browsers.map((browser) => browser.close()));
  await app.close();
  await cleanupFixture(config);
}
