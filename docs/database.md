# DB設計

[`db/schema.sql`](../db/schema.sql) を起動時に適用する。テーブルは `rimoconea` スキーマに置き、全テーブルで RLS を有効にする。Express はスキーマ所有者のDB接続を使う。

```mermaid
erDiagram
    GAMES ||--o{ QUESTIONS : contains
    GAMES ||--o{ QUESTION_BACKUPS : keeps
    GAMES ||--o{ PLAYERS : registers
    GAMES ||--o{ ANSWERS : records
    GAMES o|--o| CURRENT_GAME : points_to
    PLAYERS ||--o{ ANSWERS : submits
    QUESTIONS ||--o{ ANSWERS : receives
    GAMES ||--o{ LIFELINES : uses
    QUESTIONS ||--o{ LIFELINES : applies_to
    QUESTIONS ||--o{ AUDIENCE_VOTES : receives
    PLAYERS ||--o{ AUDIENCE_VOTES : casts
    GAMES {
        uuid id PK
        text name
        text phase
        integer revision
        uuid current_question_id FK
        timestamptz created_at
        timestamptz started_at
        timestamptz finished_at
        boolean bgm_enabled
        integer sound_volume
        boolean heartbeat_enabled
        text stage
        uuid source_game_id FK
        uuid finalist_id FK
        integer question_revision
        jsonb final_questions
        timestamptz archived_at
    }
    PLAYERS {
        uuid id PK
        uuid game_id FK
        text nickname
        text token_hash
        timestamptz joined_at
    }
    QUESTIONS {
        uuid id PK
        uuid game_id FK
        text source_id
        integer position
        text text
        jsonb options
        jsonb images
        char correct_choice
        integer points
        text explanation
        timestamptz opened_at
        timestamptz revealed_at
    }
    QUESTION_BACKUPS {
        uuid id PK
        uuid game_id FK
        text target
        jsonb questions
        timestamptz created_at
    }
    ANSWERS {
        uuid id PK
        uuid game_id FK
        uuid player_id FK
        uuid question_id FK
        char choice
        boolean correct
        integer awarded_points
        integer speed_bonus
        integer response_ms
        timestamptz answered_at
    }
    CURRENT_GAME {
        boolean singleton PK
        uuid game_id FK
    }
    LIFELINES {
        uuid game_id PK,FK
        uuid question_id FK
        text kind PK
        text[] eliminated
        text hint
        timestamptz closed_at
    }
    AUDIENCE_VOTES {
        uuid game_id PK,FK
        uuid question_id PK,FK
        uuid player_id PK,FK
        char choice
    }
    BGM_TRACK {
        boolean singleton PK
        uuid id
        text name
        bytea data
    }
    QUESTION_IMAGES {
        uuid id PK
        text content_type
        bytea data
    }
```

| 制約・処理 | 内容 |
| --- | --- |
| ゲーム境界 | 複合外部キーで、回答・現在の問題は同じゲームに属することを保証する。 |
| 一意性 | `answers(player_id, question_id)`、`players(game_id, token_hash)`、`questions(game_id, position)`、`questions(game_id, source_id)`。 |
| 競合 | `current_game` の単一行を更新ロックし、参加・回答・締切・発表・ゲーム切替を同じ境界で処理する。読み取りは共有ロック下で一貫した状態を得る。 |
| 回答時刻 | DBの時刻で、`response_ms` は受付開始から回答受信までの経過ミリ秒。速度ボーナスの対象の問題で会場投票により受付を中断した場合は、投票締切を計測の起点とする。CSVの日時はUTC。 |
| 採点 | `correct`、`awarded_points` と `speed_bonus` は発表と同じトランザクションで保存する。個人戦では基本点の10%を整数に切り捨てた値を上限とし、30秒までの残り時間の割合を掛けて小数点以下を切り上げる。順位は保存済みポイントの合計から求める。導入前に採点された回答の速度ボーナスはNULLのまま。 |
| 復元と履歴 | 起動時は既存ゲームを再利用。新規作成時は直前の個人戦の問題とファイナル用の問題を複製し、終了済みゲームとCSV用の回答を保持する。 |
| 会場音響 | ゲーム単位でBGMのオン・オフ、音量、心音の状態を保存。心音の停止は発表時のトランザクションで行う。 |
| ライフライン | ゲームID・種別の一意制約で各種1回。会場投票は `audience_votes` に保存し、通常回答と同じロックの下で確定する。 |
| ステージ | ファイナルは個人戦を参照する別ゲーム。参加者トークンを引き継ぎ、登壇者のIDにだけ採点対象の回答を許可する。やり直しは旧ゲームを履歴に残し、新しいゲームに参加者と問題を複製する。 |
| ブラウザ編集 | 出題前の差し替え、上書き前の版、編集版番号を同じトランザクションで保存する。ファイナル用の問題案は個人戦のゲームに保存する。過去ゲームと上書き前の版の取得は司会者認証を必須とする。 |
| 問題画像 | 画像データは `question_images` に保存する。問題・ファイナル用の問題案・履歴には画像IDと代替テキストが入る。参加者と会場画面が取得できる画像は公開中の問題に添付されたものに限る。 |
| BGM | 司会者がアップロードしたBGMを `bgm_track` の1レコードに保存し、各ゲームで共通に使う。 |

サーバーには64桁のランダムな参加トークンのSHA-256のみ保存する。トークンが同じ場合は登録を再利用し、ニックネームの重複を許可する。

## 旧バージョンで保存した問題を探す

司会者画面に問題の履歴がまだない場合は、接続先のSupabaseのSQL Editorで以下の読み取り用SQLを実行する。過去ゲームの問題数とタイトルを確認できる。

```sql
SELECT g.id, g.name, g.stage, g.created_at, count(q.id) AS question_count,
       jsonb_array_length(g.final_questions) AS final_draft_count
FROM rimoconea.games g
LEFT JOIN rimoconea.questions q ON q.game_id = g.id
GROUP BY g.id
ORDER BY g.created_at DESC;
```

見つかった `id` を以下の `取得したゲームID` に入れる。`questions` は問題編集で取り込める形式で、`final_questions` には個人戦で事前に編集したファイナル用の問題が入る。結果には正解が含まれるので、復元するJSON列の値を司会者用に保存する。

```sql
SELECT (
    SELECT jsonb_agg(jsonb_build_object(
      'id', q.source_id, 'order', q.position, 'text', q.text,
      'options', q.options, 'correct', q.correct_choice,
      'points', q.points, 'explanation', q.explanation
    ) ORDER BY q.position)
    FROM rimoconea.questions q WHERE q.game_id = g.id
  ) AS questions, g.final_questions
FROM rimoconea.games g
WHERE g.id = '取得したゲームID';
```
