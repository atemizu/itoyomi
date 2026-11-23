# jev-relay

itoyomi → この中継 → TypeSafe。開発者が利用料を負担する「実験」のための窓口（無料枠）。
キーは中継の中にだけ置く。質問文は中継が自分の写し（`src/questions.json`）から組み、拡張機能からは受け取らない。
本文・URL・題・語は保存もログ出力もしない。

## 受け付ける依頼
- `POST /v2/judge`（拡張機能 3.2.0 から）。送るのは依頼の種類と、次の中身だけ:
  - `{ "kind": "base", "set": "<組の名前>", "text": "…", "nw": ["…"] }` … 基本の組。組の名前は `site`・`nico`・`live`・`nicoj`・`livej`・`fic`・`ref`・`fan` のどれか（ほかは断る）
  - `{ "kind": "topic", "text": "…", "nw": ["…"] }` … 話題の 7 問（t5）
  - `{ "kind": "page", "url": "…", "title": "…", "first": "…" }` … ページの種類の 5 問（url 300 字・題 200 字・最初の文 900 字で切る）
  - `nw`（攻撃とみなさない語）は省ける。あれば、各語が文に入っていること（小文字にして部分一致）・5 語まで・1 語 2〜30 字・
    二重引用符のたぐい・改行・制御文字・見えない書式の字を含まないこと（決まりは拡張機能の `JEV_NOTATTACK.bad` の写し）・重ならないことを確かめ、どれかが外れたら断る。正しければ、注の文に語を差し込み、どの問いの末尾にも足す。
  - 文は 3,000 字で切る。依頼の中に質問文などほかの欄があっても使わない。
- `POST /v1/judge`（3.1.0 までの拡張機能）: `{ "text": "…" }` だけ。今の 3 問（q2）で聞く（前と同じ）。
- `GET /health`

## 上限（wrangler.jsonc の vars）
- `PER_ID_USD` 0.3 … 1 人（インストール 1 つ）の 1 日の上限
- `PER_IP_USD` 1.5 / `MAX_IDS_PER_IP` 10 … 同じ IP（IPv6 は /64 ごと）の合計と、新しい ID の数（ID の作り直しへの備え）
- `TOTAL_USD` 30 … 無料枠の全体の 1 日の上限。届いたら、その日は全員の無料枠を止める
  （3.2.0 には `total_limit`、3.1.0 には 3.1.0 が知っている `free_tier_unavailable` を 503 で返す）
- `ENABLED` "0" … 無料枠を止める（拡張機能には「無料枠は終了しました」が返る）
- 費用は jev の返事の入力トークンで数える（返事に使用量が無いときは、問いの文と中身の長さから多めに見積もる）。基本・話題・ページの種類は同じ上限に数える
- 日は UTC 区切り（日本時間 午前 9 時に戻る）
- 数え役（Durable Object）に届かないときは、数えずに通さず `free_tier_unavailable` を 503 で返す
- 1 回の判定で数え役を 6 回呼ぶ（確かめ 3・足し 3）。Cloudflare の無料プランの Durable Object の 1 日の上限（10 万回）だと、1 日 約 1.6 万件で止まる。`TOTAL_USD` まで使うには Workers の有料プランが要る（数は Cloudflare の今の料金の表で確かめること）

## 問いの写し
`src/questions.json` は拡張機能の `extension/jev.js`・`defaults.js` から `npm run sync` で作る（手で直さない）。
写すたびに指紋（`scripts/sync-questions.mjs` の `PIN`）を確かめ、違えば書かずに止まる。

## 手元で試す
```sh
npm test        # 偽の Meter と偽の上流で、依頼の決まり・上限・写しを確かめる（TypeSafe には送らない）
npm run mock    # ダミーの TypeSafe（別の端末で）
npm run dev     # 中継（別の端末で）
npm run smoke   # 手元の中継に当てて、上限などを確かめる
```

## 公開する手順
1. https://dash.cloudflare.com/sign-up で無料のアカウントを作る（カードは不要）
2. `npx wrangler login`（ブラウザが開くので許可する）
3. `npx wrangler secret put TYPESAFE_API_KEY`（TypeSafe のキーを貼る。この中継専用に新しく発行したキーを使う）
4. `npm run deploy`（写しの作り直し → テスト → deploy。どれかが失敗したら deploy しない）→ `https://jev-relay.<あなたの名前>.workers.dev` が出る
5. `curl https://jev-relay.<…>.workers.dev/health` で `{"ok":true,...}` を確かめる

## 止めたいとき
`wrangler.jsonc` の `ENABLED` を "0" にして `npm run deploy`。または TypeSafe のキーを無効にする。
