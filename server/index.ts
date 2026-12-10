import { createQuizServer } from './app.js';
import { readConfig } from './config.js';

try {
  const config = readConfig();
  const app = await createQuizServer(config);
  try {
    const { port, joinUrl } = await app.listen();
    console.info('server_listening', { address: config.bind, port, joinUrl });
  } catch (error) {
    await app.close();
    throw error;
  }
  let stopping = false;
  async function shutdown() {
    if (stopping) return;
    stopping = true;
    console.info('server_stopping');
    const timeout = setTimeout(() => process.exit(1), 12_000);
    timeout.unref();
    try {
      await app.close();
    } finally {
      clearTimeout(timeout);
    }
  }
  process.on('SIGTERM', () => { void shutdown().catch(() => process.exitCode = 1); });
  process.on('SIGINT', () => { void shutdown().catch(() => process.exitCode = 1); });
} catch (error) {
  if (error instanceof Error && error.name === 'ZodError') {
    console.error('startup_error: 環境変数または問題JSONの形式を確認してください。', error.message);
  } else {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    console.error('startup_error', {
      code,
      message: code ? 'データベース接続・スキーマ、またはサーバー設定を確認してください。' :
        error instanceof Error ? error.message : '起動に失敗しました。',
    });
  }
  process.exitCode = 1;
}
