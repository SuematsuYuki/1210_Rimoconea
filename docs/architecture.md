# システム構成

```mermaid
flowchart LR
    P["参加者 /"] -->|HTTPS| E["Express API・静的配信"]
    H["司会者 /host"] -->|HTTPS・認証Cookie| E
    S["会場 /screen"] -->|HTTPS| E
    E --> G["GameService・認証"]
    G -->|SQL・トランザクション| D[("Supabase PostgreSQL<br/>ローカルはPGlite")]
    G --> I["Socket.IO 更新通知"]
    I --> P
    I --> H
    I --> S
    Q["サーバー上の問題JSON"] --> G
```

Socket.IO は変更を各画面へ知らせる。ブラウザは通知時、再接続時、タブ復帰時、表示中の5秒ごとの確認でHTTPから最新スナップショットを取得する。公開APIは公開状態とトークン本人の回答だけを返し、管理者APIは認証後に名簿・分布・履歴を返す。Socket.IOにはクライアントからの操作イベントを設けず、受信した未定義イベントの接続を切断する。

同じ進行情報の読み取りを共有し、コミット時に読み取りキャッシュを破棄する。更新通知は短時間にまとめて配信する。書き込みは現在ゲームのポインター行をロックして直列化する。50人規模での運用を前提に単一のWeb Serviceを使う。

## 状態遷移

```mermaid
stateDiagram-v2
    [*] --> WAITING
    WAITING --> QUESTION_READY: 開始して第1問を出題
    QUESTION_READY --> QUESTION_OPEN: 受付開始
    QUESTION_OPEN --> QUESTION_CLOSED: 受付締切
    QUESTION_CLOSED --> ANSWER_REVEALED: 採点と正解発表
    ANSWER_REVEALED --> QUESTION_READY: 残問がある場合は次を出題
    ANSWER_REVEALED --> FINISHED: 最終問の発表後に終了
    FINISHED --> [*]
    note right of FINISHED
      司会者の新規作成操作で
      別ゲームのWAITINGを生成
    end note
```

管理者コマンドはゲームID・リビジョン・遷移元をすべて検証する。参加者の書き込みはトークンとゲームIDを確認し、回答は問題IDも検証する。正解と解説は発表時にのみ公開用のスナップショットへ加わる。外部サービス接続・認証・ゲームロジック・絞り込み済み応答・UIは別モジュールで扱う。
