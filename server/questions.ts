import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { choices } from '../shared/game.js';

const optionText = z.string().trim().min(1).max(150);
const questionsSchema = z.array(z.strictObject({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  order: z.number().int().min(1),
  text: z.string().trim().min(1).max(400),
  options: z.strictObject({ A: optionText, B: optionText, C: optionText, D: optionText }),
  correct: z.enum(choices),
  points: z.number().int().min(1).max(1_000_000),
  explanation: z.string().trim().min(1).max(600),
})).min(1).max(200);

export async function loadQuestions(path: string) {
  const questions = questionsSchema.parse(JSON.parse(await readFile(path, 'utf8')))
    .sort((a, b) => a.order - b.order);
  if (new Set(questions.map((question) => question.id)).size !== questions.length ||
    questions.some((question, i) => question.order !== i + 1)) {
    throw new Error('問題IDは重複不可です。出題順は1からの連番にしてください。');
  }
  return questions;
}
