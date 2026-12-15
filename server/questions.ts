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
