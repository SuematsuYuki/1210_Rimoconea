import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { choices } from '../shared/game.js';
import type { QuestionDraft } from '../shared/game.js';
import type { Queryable } from './db.js';
import { randomUUID } from 'node:crypto';

const optionText = z.string().trim().min(1).max(150);
export const questionsSchema = z.array(z.strictObject({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  order: z.number().int().min(1),
  text: z.string().trim().min(1).max(400),
  options: z.strictObject({ A: optionText, B: optionText, C: optionText, D: optionText }),
  correct: z.enum(choices),
  points: z.number().int().min(1).max(1_000_000),
  explanation: z.string().trim().min(1).max(600),
})).min(1).max(200).refine((questions) =>
  new Set(questions.map((question) => question.id)).size === questions.length &&
  [...questions].sort((a, b) => a.order - b.order).every((question, i) => question.order === i + 1),
  '問題IDは重複不可です。出題順は1からの連番にしてください。');

export async function loadQuestions(path: string) {
  return questionsSchema.parse(JSON.parse(await readFile(path, 'utf8')))
    .sort((a, b) => a.order - b.order);
}

export async function readQuestions(tx: Queryable, gameId: string) {
  const { rows } = await tx.query<QuestionDraft>(`
    SELECT source_id AS id, position AS "order", text, options, correct_choice AS correct, points, explanation
    FROM rimoconea.questions WHERE game_id = $1 ORDER BY position`, [gameId]);
  return rows;
}

export async function insertQuestions(tx: Queryable, gameId: string, questions: QuestionDraft[]) {
  for (const question of questions) {
    await tx.query(`
      INSERT INTO rimoconea.questions (id, game_id, source_id, position, text, options, correct_choice, points, explanation)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [randomUUID(), gameId, question.id, question.order, question.text, question.options,
      question.correct, question.points, question.explanation]);
  }
}
