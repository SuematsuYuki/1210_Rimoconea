import { z } from 'zod';
import { choices } from './game.js';

const optionText = z.string().trim().max(150);
const image = z.strictObject({ id: z.uuid().toLowerCase(), alt: z.string().trim().max(160).optional() }).optional();
const questionSchema = z.strictObject({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  order: z.number().int().min(1),
  text: z.string().trim().max(400),
  options: z.strictObject({ A: optionText, B: optionText, C: optionText, D: optionText }),
  images: z.strictObject({ prompt: image, A: image, B: image, C: image, D: image }).optional(),
  correct: z.enum(choices),
  points: z.number().int().min(1).max(1_000_000),
  explanation: z.string().trim().min(1).max(600),
}).refine(({ text, options, images }) =>
  (text || images?.prompt) && choices.every((choice) => options[choice] || images?.[choice]),
  '問題文と各選択肢には文字または画像を設定してください。');

export const questionsSchema = z.array(questionSchema).min(1).max(200).refine((questions) =>
  new Set(questions.map((question) => question.id)).size === questions.length &&
  [...questions].sort((a, b) => a.order - b.order).every((question, i) => question.order === i + 1),
  '問題IDは重複不可です。出題順は1からの連番にしてください。');
