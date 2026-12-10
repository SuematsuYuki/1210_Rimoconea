# クイズ＄リモコネア

参加者がスマートフォンから4択に回答する、司会進行型のリアルタイムクイズです。React と Express をひとつの Node.js プロセスから配信し、Socket.IO で進行を同期します。

## ローカルで起動

Node.js 24 系と npm を用意し、VS Code のターミナルで実行します。

```sh
npm ci
npm run build
npm start
```

| 画面 | URL | 用途 |
| --- | --- | --- |
| 参加者 | http://127.0.0.1:3000/ | ニックネームで参加・回答 |
| 司会者 | http://127.0.0.1:3000/host | 進行・参加者・CSV |
| 会場 | http://127.0.0.1:3000/screen | 参加用QR・問題・順位 |

初期設定では司会者パスワードは `rimoconea-local` です。データは `.local/postgres` に保存し、再起動すると続きから進行できます。ローカルでは Supabase のアカウントや接続設定は不要です。

スマートフォンを同じ Wi-Fi に接続して試す場合は、[`.env.example`](.env.example) を `.env` にコピーし、`BIND_ADDRESS=0.0.0.0`、司会者用の固有パスワード、PCのLANアドレスを含む `PUBLIC_URL`（例 `http://192.168.1.20:3000`）を設定します。起動後、端末でQRまたはURLを開きます。Wi-Fi の端末間通信や PC の受信設定については [運用手順](docs/operation.md) を参照してください。

## 問題を編集する

[`questions/sample.json`](questions/sample.json) に10問あります。別ファイルを使う場合は `QUESTION_FILE` を設定します。各問題には `id`、1からの連番の `order`、`text`、`options`（`A`〜`D`）、`correct`、`points`、`explanation` を指定します。

サーバーはゲーム作成時に問題を取り込みます。起動済みのゲームを再起動すると、保存した問題で再開します。次回分は司会画面で「新しいゲームを作成」すると取り込まれます。出題前に実際に使う問題を確認してください。

## 会場のBGMと心音

1. 会場のスピーカーにつないだ端末で `/screen` を開き、「音声を有効にする」を押します。既定で内蔵BGMがループ再生されます。
2. 曲を替える場合は、会場スクリーンの「BGM音源」でMP3やWAVを選びます。ファイルはそのタブで再生されます。再読み込み後は音声を有効にし、ファイルを選び直します。
3. `/host` の「会場の音響」でBGMのオン・オフ、音量、心音を操作できます。「心音を鳴らす」とBGMが小さくなり、心音が繰り返されます。もう一度押すか正解を発表すると、心音が止まります。

## テスト

```sh
npm test
npm run test:load
npm run test:soak
```

`npm test` は本番相当のビルドと統合テスト、`test:load` は50人の同時接続・同時回答、`test:soak` は同じ負荷で120分間の試験を実行します。後者2つはビルド後に実行し、既定で隔離したローカル DB を使用します。

## 構成と運用資料

| ディレクトリ | 内容 |
| --- | --- |
| `client/` | 参加者・司会者・会場スクリーン |
| `server/` / `shared/` | API・認証・リアルタイム同期・進行と採点・共有型 |
| `db/` / `questions/` | PostgreSQL スキーマとサーバー専用の問題 |
| `tests/` / `docs/` | 自動試験・負荷スクリプト・設計と運用資料 |

- [要求仕様](docs/requirements.md) · [システム構成](docs/architecture.md) · [DB設計](docs/database.md) · [シーケンス図](docs/sequence.md)
- [テスト計画](docs/test-plan.md) · [Render と Supabase へのデプロイ](docs/deployment.md) · [本番運用と障害復旧](docs/operation.md)
