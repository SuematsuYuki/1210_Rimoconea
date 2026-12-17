import { readFile } from 'node:fs/promises';
import type { QuestionDraft } from '../shared/game.js';
import { questionsSchema } from '../shared/questions.js';
import type { Queryable } from './db.js';
import { randomUUID } from 'node:crypto';

export async function loadQuestions(path: string) {
  return questionsSchema.parse(JSON.parse(await readFile(path, 'utf8')))
    .sort((a, b) => a.order - b.order);
}

export async function readQuestions(tx: Queryable, gameId: string) {
  const { rows } = await tx.query<Omit<QuestionDraft, 'images'> & { images: QuestionDraft['images'] | null }>(`
    SELECT source_id AS id, position AS "order", text, options, images, correct_choice AS correct, points, explanation
    FROM rimoconea.questions WHERE game_id = $1 ORDER BY position`, [gameId]);
  return rows.map(({ images, ...question }) => images ? { ...question, images } : question);
}

export async function insertQuestions(tx: Queryable, gameId: string, questions: QuestionDraft[]) {
  for (const question of questions) {
    await tx.query(`
      INSERT INTO rimoconea.questions (id, game_id, source_id, position, text, options, correct_choice, points, explanation, images)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [randomUUID(), gameId, question.id, question.order, question.text, question.options,
      question.correct, question.points, question.explanation, question.images ?? null]);
  }
}

export async function hasQuestionImages(tx: Queryable, questions: QuestionDraft[]) {
  const ids = new Set(questions.flatMap(({ images }) => Object.values(images ?? {}).map((image) => image.id)));
  if (!ids.size) return true;
  const { rows } = await tx.query('SELECT id FROM rimoconea.question_images WHERE id = ANY($1::uuid[])', [[...ids]]);
  return rows.length === ids.size;
}

function questionImageType(data: Buffer) {
  if (data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (data[0] === 255 && data[1] === 216 && data[2] === 255) return 'image/jpeg';
  const header = data.toString('latin1', 0, 12);
  if (header.startsWith('GIF87a') || header.startsWith('GIF89a')) return 'image/gif';
  if (header.startsWith('RIFF') && header.slice(8) === 'WEBP') return 'image/webp';
}

export async function storeQuestionImage(db: Queryable, data: unknown) {
  const type = Buffer.isBuffer(data) && questionImageType(data);
  if (!type) return null;
  const id = randomUUID();
  await db.query('INSERT INTO rimoconea.question_images (id, content_type, data) VALUES ($1, $2, $3)', [id, type, data]);
  return { id };
}

export async function readQuestionImage(db: Queryable, id: string) {
  const { rows: [image] } = await db.query<{ content_type: string; data: Uint8Array }>(
    'SELECT content_type, data FROM rimoconea.question_images WHERE id = $1', [id]);
  return image;
}
