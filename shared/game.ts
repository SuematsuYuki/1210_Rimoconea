export const choices = ['A', 'B', 'C', 'D'] as const;
export type Choice = typeof choices[number];
export type Phase = 'WAITING' | 'QUESTION_READY' | 'QUESTION_OPEN' |
  'QUESTION_CLOSED' | 'ANSWER_REVEALED' | 'FINISHED';
export type Action = 'start' | 'open' | 'close' | 'reveal' | 'next' | 'finish' | 'new';
export type Options = Record<Choice, string>;
export type QuestionImageSlot = 'prompt' | Choice;
export interface QuestionImage {
  id: string;
  alt?: string;
}
export type QuestionImages = Partial<Record<QuestionImageSlot, QuestionImage>>;
export const maxQuestionImageBytes = 5 * 1024 * 1024;
export type Stage = 'INDIVIDUAL' | 'FINAL';
export type QuestionTarget = 'current' | 'final';
export const speedBonusWindowMs = 30_000;

export function maxSpeedBonus(points: number) {
  return Math.floor(points / 10);
}

export type DistributionData = Record<Choice, { count: number; percentage: number }>;
export const lifelineKinds = ['narrow', 'audience', 'hint'] as const;
export const stageActions = ['reset', 'clearPlayers', 'final', 'individual'] as const;
export type StageAction = typeof stageActions[number];
export type LifelineKind = typeof lifelineKinds[number];

export interface Lifelines {
  used: LifelineKind[];
  eliminated: Choice[];
  hint: string | null;
  audience: { open: boolean; count: number; distribution: DistributionData | null } | null;
}

export const lifelineNames: Record<LifelineKind, string> = {
  narrow: '2択に絞る',
  audience: '会場投票',
  hint: 'ヒント公開',
};

export interface PublicQuestion {
  id: string;
  order: number;
  text: string;
  options: Options;
  images?: QuestionImages;
  points: number;
}

export interface QuestionDraft extends PublicQuestion {
  correct: Choice;
  explanation: string;
}

export interface QuestionEditorData {
  gameId: string;
  version: number;
  questions: QuestionDraft[];
}

export interface QuestionHistoryEntry {
  id: string;
  kind: 'game' | 'backup';
  name: string;
  stage: Stage;
  at: string;
}

export interface BgmTrack {
  id: string;
  name: string;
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

export function canJoinGame(phase: Phase) {
  return phase !== 'FINISHED';
}

export interface PublicGame {
  id: string;
  name: string;
  phase: Phase;
  stage: Stage;
  speedBonusEnabled: boolean;
  finalist: { nickname: string } | null;
  revision: number;
  sound: SoundSettings;
  lifelines: Lifelines;
  question: PublicQuestion | null;
  questionNumber: number;
  questionCount: number;
  playerCount: number;
  answeredCount: number;
  distribution: DistributionData | null;
  reveal: { correct: Choice; explanation: string } | null;
  rankings: RankingEntry[] | null;
}

export interface PlayerView {
  id: string;
  nickname: string;
  points: number;
  rank: number | null;
  canAnswer: boolean;
  audienceVote: Choice | null;
  canVote: boolean;
  answer: { questionId: string; choice: Choice; correct: boolean | null; points: number | null; speedBonus: number | null } | null;
}

export interface GameHistory {
  id: string;
  name: string;
  createdAt: string;
  finishedAt: string | null;
  archived: boolean;
  stage: Stage;
}

export interface Snapshot {
  game: PublicGame;
  player?: PlayerView | null;
  host?: {
    players: RankingEntry[];
    finalTotals: { individual: number; final: number; combined: number } | null;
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
