CREATE SCHEMA IF NOT EXISTS rimoconea;

CREATE TABLE IF NOT EXISTS rimoconea.games (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  phase text NOT NULL DEFAULT 'WAITING'
    CHECK (phase IN ('WAITING', 'QUESTION_READY', 'QUESTION_OPEN', 'QUESTION_CLOSED', 'ANSWER_REVEALED', 'FINISHED')),
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  current_question_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  started_at timestamptz,
  finished_at timestamptz,
  CHECK ((phase = 'WAITING') = (current_question_id IS NULL)),
  CHECK ((phase = 'WAITING') = (started_at IS NULL)),
  CHECK ((phase = 'FINISHED') = (finished_at IS NOT NULL))
);

ALTER TABLE rimoconea.games
  ADD COLUMN IF NOT EXISTS bgm_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS sound_volume integer NOT NULL DEFAULT 35 CHECK (sound_volume BETWEEN 0 AND 100),
  ADD COLUMN IF NOT EXISTS heartbeat_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS stage text NOT NULL DEFAULT 'INDIVIDUAL' CHECK (stage IN ('INDIVIDUAL','FINAL')),
  ADD COLUMN IF NOT EXISTS source_game_id uuid REFERENCES rimoconea.games(id),
  ADD COLUMN IF NOT EXISTS finalist_id uuid,
  ADD COLUMN IF NOT EXISTS question_revision integer NOT NULL DEFAULT 0 CHECK (question_revision >= 0),
  ADD COLUMN IF NOT EXISTS final_questions jsonb CHECK (jsonb_typeof(final_questions) = 'array'),
  ADD COLUMN IF NOT EXISTS archived_at timestamptz,
  ADD COLUMN IF NOT EXISTS paused_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'rimoconea' AND table_name = 'games' AND column_name = 'speed_bonus_enabled') THEN
    ALTER TABLE rimoconea.games ADD COLUMN speed_bonus_enabled boolean NOT NULL DEFAULT false;
    UPDATE rimoconea.games SET speed_bonus_enabled = true WHERE stage = 'INDIVIDUAL' AND phase = 'WAITING';
    ALTER TABLE rimoconea.games ALTER COLUMN speed_bonus_enabled SET DEFAULT true;
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS rimoconea.questions (
  id uuid PRIMARY KEY,
  game_id uuid NOT NULL REFERENCES rimoconea.games(id),
  source_id text NOT NULL,
  position integer NOT NULL CHECK (position > 0),
  text text NOT NULL,
  options jsonb NOT NULL CHECK (jsonb_typeof(options) = 'object' AND options ?& ARRAY['A','B','C','D']),
  correct_choice char(1) NOT NULL CHECK (correct_choice IN ('A','B','C','D')),
  points integer NOT NULL CHECK (points BETWEEN 1 AND 1000000),
  explanation text NOT NULL,
  opened_at timestamptz,
  revealed_at timestamptz,
  UNIQUE (game_id, id),
  UNIQUE (game_id, source_id),
  UNIQUE (game_id, position)
);

ALTER TABLE rimoconea.questions ADD COLUMN IF NOT EXISTS images jsonb CHECK (jsonb_typeof(images) = 'object');

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'games_current_question_fk'
      AND conrelid = 'rimoconea.games'::regclass) THEN
    ALTER TABLE rimoconea.games ADD CONSTRAINT games_current_question_fk
      FOREIGN KEY (id, current_question_id) REFERENCES rimoconea.questions(game_id, id);
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS rimoconea.players (
  id uuid PRIMARY KEY,
  game_id uuid NOT NULL REFERENCES rimoconea.games(id),
  nickname text NOT NULL CHECK (char_length(nickname) BETWEEN 1 AND 24),
  token_hash text NOT NULL CHECK (char_length(token_hash) = 64),
  joined_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (game_id, id),
  UNIQUE (game_id, token_hash)
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'games_stage_finalist_fk'
      AND conrelid = 'rimoconea.games'::regclass) THEN
    ALTER TABLE rimoconea.games ADD CONSTRAINT games_stage_finalist_fk
      FOREIGN KEY (id, finalist_id) REFERENCES rimoconea.players(game_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'games_stage_source_check'
      AND conrelid = 'rimoconea.games'::regclass) THEN
    ALTER TABLE rimoconea.games DROP CONSTRAINT IF EXISTS games_stage_context_check;
    ALTER TABLE rimoconea.games ADD CONSTRAINT games_stage_source_check
      CHECK ((stage = 'FINAL' AND source_game_id IS NOT NULL)
        OR (stage = 'INDIVIDUAL' AND source_game_id IS NULL AND finalist_id IS NULL));
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS rimoconea.answers (
  id uuid PRIMARY KEY,
  game_id uuid NOT NULL REFERENCES rimoconea.games(id),
  player_id uuid NOT NULL,
  question_id uuid NOT NULL,
  choice char(1) NOT NULL CHECK (choice IN ('A','B','C','D')),
  correct boolean,
  awarded_points integer CHECK (awarded_points >= 0),
  response_ms integer NOT NULL CHECK (response_ms >= 0),
  answered_at timestamptz NOT NULL,
  FOREIGN KEY (game_id, player_id) REFERENCES rimoconea.players(game_id, id),
  FOREIGN KEY (game_id, question_id) REFERENCES rimoconea.questions(game_id, id),
  UNIQUE (player_id, question_id),
  CHECK ((correct IS NULL) = (awarded_points IS NULL)),
  CHECK (awarded_points IS NULL OR (correct AND awarded_points > 0) OR (NOT correct AND awarded_points = 0))
);

CREATE INDEX IF NOT EXISTS answers_game_question ON rimoconea.answers(game_id, question_id);

ALTER TABLE rimoconea.answers ADD COLUMN IF NOT EXISTS speed_bonus integer
  CHECK (speed_bonus IS NULL OR (awarded_points IS NOT NULL AND speed_bonus BETWEEN 0 AND awarded_points));

CREATE TABLE IF NOT EXISTS rimoconea.lifelines (
  game_id uuid NOT NULL REFERENCES rimoconea.games(id),
  question_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('narrow', 'audience', 'hint')),
  eliminated text[] CHECK (cardinality(eliminated) = 2 AND eliminated <@ ARRAY['A','B','C','D']),
  hint text CHECK (char_length(hint) BETWEEN 1 AND 140),
  closed_at timestamptz,
  PRIMARY KEY (game_id, kind),
  FOREIGN KEY (game_id, question_id) REFERENCES rimoconea.questions(game_id, id),
  CHECK ((kind = 'narrow') = (eliminated IS NOT NULL)),
  CHECK ((kind = 'hint') = (hint IS NOT NULL)),
  CHECK (closed_at IS NULL OR kind = 'audience')
);

CREATE TABLE IF NOT EXISTS rimoconea.audience_votes (
  game_id uuid NOT NULL REFERENCES rimoconea.games(id),
  question_id uuid NOT NULL,
  player_id uuid NOT NULL,
  choice char(1) NOT NULL CHECK (choice IN ('A','B','C','D')),
  PRIMARY KEY (game_id, question_id, player_id),
  FOREIGN KEY (game_id, question_id) REFERENCES rimoconea.questions(game_id, id),
  FOREIGN KEY (game_id, player_id) REFERENCES rimoconea.players(game_id, id)
);

CREATE TABLE IF NOT EXISTS rimoconea.current_game (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  game_id uuid REFERENCES rimoconea.games(id)
);

CREATE TABLE IF NOT EXISTS rimoconea.question_backups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id uuid NOT NULL REFERENCES rimoconea.games(id),
  target text NOT NULL CHECK (target IN ('current', 'final')),
  questions jsonb NOT NULL CHECK (jsonb_typeof(questions) = 'array'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS rimoconea.bgm_track (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  id uuid NOT NULL,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 140),
  data bytea NOT NULL CHECK (octet_length(data) BETWEEN 1 AND 12582912)
);

CREATE TABLE IF NOT EXISTS rimoconea.question_images (
  id uuid PRIMARY KEY,
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp', 'image/gif')),
  data bytea NOT NULL CHECK (octet_length(data) BETWEEN 1 AND 5242880)
);
INSERT INTO rimoconea.current_game (singleton) VALUES (true) ON CONFLICT DO NOTHING;

ALTER TABLE rimoconea.games ENABLE ROW LEVEL SECURITY;
ALTER TABLE rimoconea.questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE rimoconea.question_backups ENABLE ROW LEVEL SECURITY;
ALTER TABLE rimoconea.players ENABLE ROW LEVEL SECURITY;
ALTER TABLE rimoconea.answers ENABLE ROW LEVEL SECURITY;
ALTER TABLE rimoconea.lifelines ENABLE ROW LEVEL SECURITY;
ALTER TABLE rimoconea.audience_votes ENABLE ROW LEVEL SECURITY;
ALTER TABLE rimoconea.current_game ENABLE ROW LEVEL SECURITY;
ALTER TABLE rimoconea.bgm_track ENABLE ROW LEVEL SECURITY;
ALTER TABLE rimoconea.question_images ENABLE ROW LEVEL SECURITY;
