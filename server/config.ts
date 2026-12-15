import { randomBytes } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.string().optional(),
  RENDER: z.string().optional(),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  BIND_ADDRESS: z.string().min(1).optional(),
  DATABASE_URL: z.string().min(1).optional(),
  DATABASE_CA: z.string().optional(),
  LOCAL_DATA_DIR: z.string().min(1).default('.local/postgres'),
  HOST_PASSWORD: z.string().min(8).max(200).optional(),
  SESSION_SECRET: z.string().min(32).optional(),
  PUBLIC_URL: z.url({ protocol: /^https?$/ }).optional(),
  GAME_NAME: z.string().trim().min(1).max(80).default('クイズ＄リモコネア'),
  QUESTION_FILE: z.string().min(1).default('questions/sample.json'),
  GAME_HISTORY_RETENTION_DAYS: z.coerce.number().int().min(0).max(3650).default(90),
});

export function readConfig(env: NodeJS.ProcessEnv = process.env) {
  const values = schema.parse(env);
  const production = values.NODE_ENV === 'production' || Boolean(values.RENDER);
  const bind = values.BIND_ADDRESS ?? (production ? '0.0.0.0' : '127.0.0.1');
  const loopback = ['localhost', '127.0.0.1', '::1'].includes(bind);
  const publicUrl = values.PUBLIC_URL ? new URL(values.PUBLIC_URL) : undefined;
  if (publicUrl && (publicUrl.pathname !== '/' || publicUrl.search || publicUrl.hash ||
    publicUrl.username || publicUrl.password)) {
    throw new Error('PUBLIC_URL にはオリジンのみを指定してください。');
  }
  if (production && (!values.DATABASE_URL || !values.SESSION_SECRET || publicUrl?.protocol !== 'https:')) {
    throw new Error('本番では DATABASE_URL、SESSION_SECRET、HTTPS の PUBLIC_URL が必要です。');
  }
  if ((production || !loopback) && (!values.HOST_PASSWORD || values.HOST_PASSWORD === 'rimoconea-local')) {
    throw new Error('外部から接続する場合は固有の HOST_PASSWORD が必要です。');
  }
  return {
    ...values,
    production,
    bind,
    publicOrigin: publicUrl?.origin,
    hostPassword: values.HOST_PASSWORD ?? 'rimoconea-local',
    sessionSecret: values.SESSION_SECRET ?? randomBytes(32).toString('hex'),
  };
}

export type Config = ReturnType<typeof readConfig>;

export function participantUrl(config: Config, port: number) {
  if (config.publicOrigin) return config.publicOrigin + '/';
  const ipv4 = Object.values(networkInterfaces()).flat()
    .find((address) => address?.family === 'IPv4' && !address.internal)?.address;
  const host = config.bind === '0.0.0.0' ? ipv4 ?? '127.0.0.1' : config.bind;
  return new URL(`http://${host.includes(':') ? '[' + host + ']' : host}:${port}/`).href;
}
