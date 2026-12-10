export const choices = ['A', 'B', 'C', 'D'] as const;
export type Choice = typeof choices[number];
export type Phase = 'WAITING' | 'QUESTION_READY' | 'QUESTION_OPEN' |
  'QUESTION_CLOSED' | 'ANSWER_REVEALED' | 'FINISHED';
export type Action = 'start' | 'open' | 'close' | 'reveal' | 'next' | 'finish' | 'new';
export type Options = Record<Choice, string>;

export interface PublicQuestion {
  id: string;
  order: number;
  text: string;
  options: Options;
  points: number;
}

export interface RankingEntry {
  id: string;
  nickname: string;
  points: number;
  rank: number;
}

export interface SoundSettings {
  bgm: boolean;
  volume: number;
  heartbeat: boolean;
}

export function canPlayHeartbeat(phase: Phase) {
  return phase !== 'ANSWER_REVEALED' && phase !== 'FINISHED';
}

export interface PublicGame {
  id: string;
  name: string;
  phase: Phase;
  revision: number;
  sound: SoundSettings;
  question: PublicQuestion | null;
  questionNumber: number;
  questionCount: number;
  playerCount: number;
  answeredCount: number;
  distribution: Record<Choice, { count: number; percentage: number }> | null;
  reveal: { correct: Choice; explanation: string } | null;
  rankings: RankingEntry[] | null;
}

export interface PlayerView {
  id: string;
  nickname: string;
  points: number;
  rank: number | null;
  answer: { questionId: string; choice: Choice; correct: boolean | null; points: number | null } | null;
}

export interface GameHistory {
  id: string;
  name: string;
  createdAt: string;
  finishedAt: string | null;
}

export interface Snapshot {
  game: PublicGame;
  player?: PlayerView | null;
  host?: {
    players: RankingEntry[];
    distribution: NonNullable<PublicGame['distribution']>;
    history: GameHistory[];
  };
}

export const phaseLabels: Record<Phase, string> = {
  WAITING: '参加受付中',
  QUESTION_READY: '出題中',
  QUESTION_OPEN: '回答受付中',
  QUESTION_CLOSED: '回答締切',
  ANSWER_REVEALED: '正解発表',
  FINISHED: 'ゲーム終了',
};
