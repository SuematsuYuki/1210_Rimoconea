# 主要シーケンス

## 参加と回答

```mermaid
sequenceDiagram
    actor P as 参加者
    participant B as ブラウザ
    participant A as Express
    participant D as PostgreSQL
    participant S as Socket.IO
    P->>B: QRを開いてニックネームを入力
    B->>B: ランダムな参加トークンを保存
    B->>A: POST 参加（トークン・ゲームID）
    A->>D: ゲーム終了前であることを確認して登録
    D-->>A: COMMIT
    A-->>B: 参加者ID
    A-->>S: 状態変更を通知
    P->>B: ファイナルアンサー
    B->>A: POST 回答（トークン・ゲームID・問題ID・選択肢）
    A->>D: 状態と重複を確認して回答を保存
    alt 保存済み（同じ選択肢を再送した場合を含む）
        D-->>A: COMMIT
        A-->>B: 受付完了
        A-->>S: 状態変更を通知
    else 保存失敗または締切
        D-->>A: ロールバック
        A-->>B: エラー
    end
```

## 正解発表と復旧

```mermaid
sequenceDiagram
    actor H as 司会者
    participant A as Express
    participant D as PostgreSQL
    participant S as Socket.IO
    participant B as 参加者・会場ブラウザ
    H->>A: 認証済み：正解発表（ゲームID・リビジョン）
    A->>D: 締切確認、採点、発表状態へ更新
    D-->>A: COMMIT
    A-->>S: 状態変更
    S-->>B: changed
    B->>A: GET スナップショット
    A-->>B: 正解・分布・表示用得点
    Note over A,B: 切断またはサーバー再起動
    B->>S: 自動再接続
    B->>A: GET スナップショット（同じ参加トークン）
    A->>D: 現在ゲーム・回答・ポイントを読込
    A-->>B: 最新状態と保存済み回答
```
