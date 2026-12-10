import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Request, Response } from 'express';
import type { Config } from './config.js';

const cookieName = 'rimoconea_host';
const maxAge = 8 * 60 * 60 * 1000;
const tokenPattern = /^[a-f0-9]{64}$/;

export function playerToken(req: Request) {
  const value = req.get('authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  return value && tokenPattern.test(value) ? value : undefined;
}

export function hostAuth(config: Config) {
  const passwordHash = createHash('sha256').update(config.hostPassword).digest();
  const sign = (value: string) => createHmac('sha256', config.sessionSecret).update(value).digest();
  const cookieOptions = { httpOnly: true, sameSite: 'strict', secure: config.production, path: '/api/host' } as const;

  return {
    verifyPassword: (password: string) => timingSafeEqual(passwordHash, createHash('sha256').update(password).digest()),
    login(response: Response) {
      const expiry = String(Date.now() + maxAge);
      response.cookie(cookieName, expiry + '.' + sign(expiry).toString('hex'), { ...cookieOptions, maxAge });
    },
    logout(response: Response) {
      response.clearCookie(cookieName, cookieOptions);
    },
    authorized(request: Request) {
      const cookie = request.headers.cookie?.split(';').map((value) => value.trim())
        .find((value) => value.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
      const parts = cookie?.match(/^(\d{13})\.([a-f0-9]{64})$/);
      return Boolean(parts && Number(parts[1]) > Date.now() &&
        timingSafeEqual(sign(parts[1]), Buffer.from(parts[2], 'hex')));
    },
  };
}
