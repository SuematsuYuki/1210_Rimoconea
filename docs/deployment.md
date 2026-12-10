# Render と Supabase へのデプロイ

## 1. Supabaseを準備する

1. 専用のSupabaseプロジェクトを用意する。ダッシュボードの **Connect** から PostgreSQL の Session pooler 接続文字列を取得する。RenderからIPv4で接続する場合はポート5432の Session pooler を使う。
2. URI内のDBパスワードをURLエンコードして `DATABASE_URL` に設定する。DBユーザーには専用スキーマの作成権限が必要。最初の起動時にアプリがスキーマを適用する。
3. DB接続は証明書を検証するTLSを使う。接続先に専用CAが必要なら、Supabaseから対応する証明書を取得し、`DATABASE_CA` にPEM形式で設定する。 [SupabaseのPostgreSQL接続ガイド](https://supabase.com/docs/guides/database/connecting-to-postgres)

## 2. Renderの設定

用意済みのリポジトリ `1210_Rimoconea` を接続し、新規Web Serviceまたは [`render.yaml`](../render.yaml) のBlueprintを使用する。Blueprintは無料の検証用サービスと自動デプロイ無効を指定している。無料枠には休止や使用上限があるため、本番前に選択プランと当日の稼働条件を確認する。 [Blueprint仕様](https://render.com/docs/blueprint-spec) · [無料サービスの制約](https://render.com/docs/free)

| 項目 | 設定 |
| --- | --- |
| Runtime | Node |
| Branch | `master` |
| Region | Singapore |
| Build Command | `npm ci && npm run build` |
| Start Command | `npm start` |
| Bind | `0.0.0.0` |
| Port | Renderの `PORT` |
| Health Check | `/health` |
| インスタンス数 | 1 |

| 環境変数 | 値 |
| --- | --- |
| `NODE_ENV` / `NODE_VERSION` | `production` / `24.x` |
| `NPM_CONFIG_INCLUDE` | `dev`。ビルドでTypeScriptとViteを使う。 |
| `DATABASE_URL` | Supabase PostgreSQLの接続文字列。 |
| `DATABASE_CA` | 接続方式が要求する場合にPEMを設定。 |
| `PUBLIC_URL` | 参加者が開くHTTPSのオリジン。例 `https://your-service.onrender.com`。QRと接続元検証に使用。 |
| `HOST_PASSWORD` | 固有の十分に長い管理者パスワード。 |
| `SESSION_SECRET` | 32文字以上のランダムな値。BlueprintではRenderが自動生成。 |
| `QUESTION_FILE` | 必要に応じて、デプロイに含まれるサーバー用問題ファイルを指定。既定は `questions/sample.json`。 |

以下のコマンドでセッション用秘密鍵を生成できる。値はRenderの環境変数画面で設定する。

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

HTTPSの `PUBLIC_URL`、DB接続文字列、セッション秘密鍵、管理者パスワードが揃うと本番モードで起動する。ブラウザは `PUBLIC_URL` と同じホスト名を使う。単一サービスからReactとSocket.IOを配信する。 [Renderのヘルスチェック](https://render.com/docs/health-checks) · [RenderのWebSocket運用](https://render.com/docs/websocket)

## 3. 初回起動を確認する

1. ログに `server_listening` が出て、`/health` が200を返すことを確認する。
2. 同じHTTPSオリジンの `/`、`/host`、`/screen` を開き、QR、管理者ログイン、参加、回答保存とCSVを確認する。
3. 練習環境で再起動し、同じ状態に復帰することを確認する。イベント用と検証用のDBを分け、当日のゲームを受付状態にしておく。
