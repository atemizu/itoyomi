# itoyomi - 対立的な投稿を非表示（v3.4.1）

**itoyomi - Hide Hostile Posts**

開いたページの文を AI（Google `gemini-decision-2` / Liquid AI `d1.3-ultra` / TypeSafe `jev-latest`）に送り、攻撃・見下し・対立を煽る意図のある投稿やスパム・釣りタイトルを隠す Chromium 拡張機能（Manifest V3）です。画面は 9 言語に対応しています。

## 入れ方

1. `chrome://extensions`（Brave は `brave://extensions`）を開き、「デベロッパー モード」を入れる
2. 「パッケージ化されていない拡張機能を読み込む」でこのフォルダを選ぶ（更新したときは ↻ を押す）
3. 初回の説明を読んで「同意して始める」を押すと動作します（API キー未設定時は共有中継サーバーを利用）
4. 自分の API キーを使う場合は、ツールバーのアイコンからポップアップを開き、「API キー（任意）」欄に貼り付けて「保存」を押します（プレフィックスからプロバイダを自動判定します）

## API キーと通信経路

- **自分の API キー（推奨）**: 中継サーバーを通らず、選択した AI 提供元へ直接送信します。ポップアップに貼るだけでプレフィックスから自動切替されます。
  - **Google AI Studio（推奨・`gemini-decision-2`）**: `AIza...` / `AQ....`（Google 側の無料枠あり）
  - **Liquid AI（`d1.3-ultra`）**: `liquid_...`（YouTube 煽りタイトルのサムネイル画像判定にも対応）
  - **TypeSafe（`jev-latest`）**: `ts_...`
- **API キー未設定（共有中継）**: 制作者が運営する中継サーバー（Cloudflare Workers、`../relay`）を経由して Liquid AI（`d1.3-ultra`）へ送信します。
  - 中継サーバーは受け取った文章・URL・題・語を保存せず、ログにも残しません。
  - 1 人 1 日の上限（日本時間の午前 9 時にリセット）と全体の上限があります。制作者による利用料負担は予告なく終了することがあります。
- 通信失敗や上限到達時は、文を隠さずそのまま表示します（理由はポップアップに表示されます）。

Google 社・Liquid AI 社・TypeSafe 社とは無関係の非公式の拡張機能です。AI 判定には誤判定があり得るため、重要な判断の根拠にはしないでください。

## 主な対応サイトと機能

- **対応サイト**（`content.js` の `SITES`）:
  X（引用ポスト分離・個別ポスト遷移対応）、Bluesky、Threads、YouTube（コメント・返信・ライブチャット・コミュニティ投稿・動画タイトル・サムネイル判定）、ニコニコ動画（コメント一覧・流れるコメント・動画カード）、ニコニコ生放送（コメント欄・画面上の弾幕 canvas）、ニコニコ大百科、Reddit（新旧）、Yahoo!ニュースのコメント、5ch、おーぷん2ch、Hacker News、Mastodon / Fediverse、Togetter、Steam レビュー、AO3、カクヨムなど。
- **アカウント／チャンネル別除外**: 主要 SNS・YouTube・ニコ動／ニコ生で、特定ユーザーやチャンネルを除外できます。
- **話題フィルター**: 政治・社会、陰謀論、ゴシップ、性的表現、つらい話題を個別にオン／オフできます。
- **対象外サイト**: メール・チャット・AI チャット・銀行・証券・納税などの機密サイトは既定で対象外です。同意するまで、および拡張機能をオフにしている間は送信しません。

## ファイル構成

- `content.js` / `content.css` / `generic.js` — 投稿の検出・目隠し（`data-jevh`）・SPA 遷移同期・アカウント除外
- `background.js` — 2 段階カスケード判定（1 次 8 件バッチ軽量ゲート → 2 次詳細判定）、IndexedDB キャッシュ、レート／休止制御、秘密情報の安全な保持
- `jev.js` / `defaults.js` — プロンプト定義（`q7` ハイブリッド `verdict` + `camo`、`t15` 話題、`g7` ゲート）、判定しきい値（`jevVerdict`）、送信前の秘密情報マスキング
- `nico-main.js` — ニコニコ動画／ニコニコ生放送の MAIN ワールド側で動作し、非表示コメントの canvas 描画をスキップ
- `popup.html` / `popup.js` / `options.html` / `options.js` — ポップアップと設定画面（9 言語 `_locales/`）

## テスト・同期

```sh
cd ../relay && npm run sync && npm test
```

問いの文（`jev.js`）を変更した場合は、`TOPIC_VERSION` / `GATE_VERSION` / `PROMPT_REV` を上げ、`../relay` の `scripts/sync-questions.mjs` の `PIN` を更新して `npm run sync && npm test` を通してからリレーをデプロイしてください。
