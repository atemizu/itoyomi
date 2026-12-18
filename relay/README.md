# jev-relay（v3.4.1）

itoyomi（API キー未設定時）→ この中継サーバー → Liquid AI（`d1.3-ultra`）。
制作者が AI 提供元への利用料を負担するための共有中継（Cloudflare Workers）です。
API キーは中継サーバーの中にだけ置き、質問文は中継サーバー自身の写し（`src/questions.json`）から組み立てます（拡張機能からは受け取りません）。
本文・URL・題・語は保存もログ出力もしません。

## 受け付ける依頼
- `POST /v2/judge`:
  - `{ "kind": "base", "set": "<組の名前>", "text": "…", "nw": ["…"], "topics": ["…"] }` … 基本の組（`site`・`nico`・`live`・`nicoj`・`livej`・`fic`・`ref`・`fan`、`q7` ハイブリッド＋任意で話題相乗り）
  - `{ "kind": "gate", "items": ["…"], "topics": ["…"], "nw": ["…"] }` … 1 次軽量ゲート（最大 8 件バッチ、`g7`）
  - `{ "kind": "topic", "text": "…", "nw": ["…"], "topics": ["…"] }` … 話題の問い（`t15`）
  - `{ "kind": "page", "url": "…", "title": "…", "first": "…" }` … ページの種類の 5 問（`p2`）
- `POST /v1/judge`（旧版 3.1.0 互換）: `{ "text": "…" }` のみ（`q2`）。
- `GET /health`

## 上限とセキュリティ（`wrangler.jsonc`）
- `PER_ID_USD` 0.3 … 1 インストールあたりの 1 日の上限
- `PER_IP_USD` 1.5 / `MAX_IDS_PER_IP` 10 … 同じ IP（IPv6 は `/64` ごと）の合計と新規 ID 上限
- `TOTAL_USD` 30 … 共有中継全体の 1 日の上限（達したら日本時間の午前 9 時まで停止）
- `ENABLED` `"0"` … 共有中継を停止
- `ALLOWED_ORIGINS` / `IP_HASH_SECRET`（HMAC による日次 IP ハッシュ）によるアクセス制御・プライバシー保護
- 日は UTC 区切り（日本時間 午前 9 時にリセット）

## 問いの写し
`src/questions.json` は `../extension/jev.js`・`defaults.js` から `npm run sync` で生成します（手で編集しません）。
`scripts/sync-questions.mjs` の `PIN` 指紋と一致しない場合は書き込まずに停止します。

## テストとデプロイ
```sh
npm run sync    # extension/ から src/questions.json を同期
npm test        # ユニットテスト（14 件）
npm run deploy  # sync → test → wrangler deploy
```

デプロイ後、`curl https://jev-relay.<account>.workers.dev/health` で `{"ok":true,...,"tv":"t15",...}` を確認してください。
