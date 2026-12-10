import { randomUUID } from 'node:crypto';
import type { BgmTrack } from '../shared/game.js';
import type { Queryable } from './db.js';
import { HttpError } from './game.js';

function audioType(data: Buffer) {
  if (data.length < 12) return undefined;
  const header = data.toString('ascii', 0, 12);
  if (header.startsWith('RIFF') && header.slice(8) === 'WAVE') return 'audio/wav';
  if (header.startsWith('OggS')) return 'audio/ogg';
  if (header.slice(4, 8) === 'ftyp') return 'audio/mp4';
  if (header.startsWith('ID3') || (data[0] === 0xff && (data[1] & 0xe0) === 0xe0)) return 'audio/mpeg';
  return undefined;
}

export async function readBgmInfo(db: Queryable) {
  const { rows: [track] } = await db.query<BgmTrack>('SELECT id, name FROM rimoconea.bgm_track WHERE singleton');
  return track ?? null;
}

export async function readBgmAudio(db: Queryable, id: string) {
  const { rows: [track] } = await db.query<{ data: Uint8Array }>('SELECT data FROM rimoconea.bgm_track WHERE id = $1', [id]);
  if (!track) throw new HttpError(404, '保存済みの音源が見つかりません。');
  const body = Buffer.from(track.data);
  return { body, type: audioType(body) ?? 'application/octet-stream' };
}

export async function uploadBgm(db: Queryable, name: string, data: Buffer): Promise<BgmTrack> {
  if (!Buffer.isBuffer(data) || !audioType(data)) throw new HttpError(400, 'MP3・WAV・M4A・Oggの音源を選んでください。');
  const id = randomUUID();
  await db.query(`
    INSERT INTO rimoconea.bgm_track (id, name, data) VALUES ($1, $2, $3)
    ON CONFLICT (singleton) DO UPDATE SET id = EXCLUDED.id, name = EXCLUDED.name, data = EXCLUDED.data`, [id, name, data]);
  return { id, name };
}
