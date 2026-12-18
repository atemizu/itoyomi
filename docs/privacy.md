---
title: itoyomi プライバシーポリシー
---

# itoyomi プライバシーポリシー

最終更新: 2026-12-18（v3.4.1: Google `gemini-decision-2`・Liquid AI `d1.3-ultra`・TypeSafe `jev-latest` のマルチプロバイダ対応、YouTube サムネイル判定、表現の整理）

## データの取り扱いについて（概要）

攻撃・見下し・対立を煽る投稿を見つけて隠すために、閲覧中のページの文章や URL（YouTube 動画カードでは設定によりサムネイル画像）を AI 提供元へ送って判定します。

- 判定にだけ使用します（中継サーバーは保存・ログを残しません）
- メール・銀行・チャット・AI チャットなどは既定で対象外です
- 同意するまで、および拡張機能をオフにしている間は送信しません
- ご自身の API キー（Google / Liquid AI / TypeSafe）を設定すると、中継サーバーを通らず直接各 AI 提供元へ送信されます
- Google 社・Liquid AI 社・TypeSafe 社とは無関係の非公式の拡張機能です。

itoyomi（以下「本拡張機能」）は、ウェブページ上の攻撃・見下し・対立を煽る意図のある投稿を AI で判定して隠すブラウザ拡張機能です。本拡張機能が扱うデータについて説明します。ソースコードは <https://github.com/atemizu/itoyomi> で公開しています。

## 1. 送信するデータ

インストール後、最初に送るものと送り先を表示して同意を求めます。「同意して始める」を押すまで、文は送りません。
送るものの説明を変えたときは、更新した方にも説明を出し直し、改めて同意するまで送りません。

判定のため、次のものを送信します。

- 開いているページのうち画面の近く（上下 1 画面ぶん）にある投稿・段落の文（1 件あたり最大 3,000 字）。
- ページの種類（掲示板・小説・辞書など）を見分けるため、対応サイト以外の汎用ページではページごとに 1 回、ページの URL（「#」より後ろと、共有・追跡用の印を落としたもの。最大 300 字）、ページの題（最大 200 字）、そのページで最初に拾った文 6 件（合わせて最大 900 字）。シークレットウィンドウでは送りません。
- 設定の「攻撃とみなさない語」に入れた語のうち、送る文に入っている語（その語だけでは悪口に数えないよう、問いに注を足すため）。
- YouTube のサムネイル画像（後述の条件を満たす場合のみ）。

送り先は次のとおりです。

- **API キー未設定（共有中継・既定）**: 制作者が運営する中継サーバー（Cloudflare Workers、`jev-relay.ari639590.workers.dev`）を経由して、Liquid AI（`api.liquid.ai`）に送信します。判定の問いの文は中継サーバーが組みます。
- **自分の API キーを設定した場合**: 中継サーバーを通らず、設定したモデルに応じて Google（`generativelanguage.googleapis.com`）・Liquid AI（`api.liquid.ai`）・TypeSafe（`api.typesafe.ai`）のいずれかへ直接送信します。

上に書いたもの以外（Cookie・入力欄の中身、投稿者名などの付随情報）を別に付けて送ることはありません。ただし、文や題そのものに名前などの個人情報が含まれている場合は、その一部として送信されます。URL にも、ページによっては検索語などが含まれます。

## 2. 中継サーバーでの扱い

制作者が内容を見られないよう、中継サーバーは受け取った文・URL・題・語を保存せず、ログにも残さない作りにしています（`relay/src/core.js`）。ただし、実際に動いている中継サーバーが公開コードと同一かどうかは、利用者の側からは確認できません。

API キー未設定（共有中継）の 1 日の上限を管理するため、中継サーバーは次の値を使います。

- 拡張機能ごとのランダムな ID（入れ直すまで同じ値）
- IP アドレスから日ごとに作ったハッシュ値（元の IP アドレスは保存しません）

これらはその日の利用量の管理にだけ使い、約 36 時間で消去します。共有中継には 1 人 1 日の上限と全体の上限があり、達するとその日（日本時間の午前 9 時まで）は止まります。

Chrome ウェブストアのページで、本拡張機能が「位置情報」を扱うと表示されているのは、このためです。IP アドレスは 1 日の上限の管理だけに使い、地域の推定など位置を知る目的には使いません。

## 3. 端末内に保存するデータ

設定、今日の利用件数、API キー（任意）、上記のランダムな ID、判定結果の覚え書き（文のハッシュと点数。ページの種類は、ページの URL のハッシュと点数）は、お使いのブラウザの中（`chrome.storage.local` と IndexedDB）にだけ保存し、制作者には送りません。URL のハッシュから元の URL は読めませんが、ある URL を開いたかどうかは、同じハッシュを作れば確かめられます。覚え書きは、拡張機能を消すと一緒に消えます。

## 4. 第三者

- **Google** / **Liquid AI** / **TypeSafe**: 文の判定を行います（キー未設定時は中継経由で Liquid AI、自分の API キー時は選択したプロバイダへ直接）。送信された文の取り扱いは、各プロバイダの規約とプライバシーポリシーに従います。
- **Cloudflare**: 中継サーバーを動かす基盤です。

データの販売、広告への利用、判定以外の目的での利用はしません。

本拡張機能によるユーザーデータの利用は、[Chrome Web Store ユーザーデータに関するポリシー](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq)（Limited Use の要件を含む）に従います。

## 5. 対象外にするサイト

メール・チャット・AI チャット・銀行・証券・納税などのサイトは、既定で「使わないサイト」に入れてあり、文を送りません。それ以外のサイトでも、パスワード欄のあるページや銀行・ログインらしいホスト名は自動で避けますが、すべてを見分けられるわけではありません。見られたくない文が出るサイトは、設定の「使わないサイト」に追加してください。

## 6. 共有中継（API キー未設定）の終了について

API キー未設定時に利用する共有中継は、制作者が AI 提供元への利用料を負担して提供しているもので、予告なく終了することがあります。

### YouTube サムネイル画像の取り扱い（自分の Liquid AI API キー＋煽りタイトル非表示 ON 時のみ）

ご自身の Liquid AI API キーを設定し、かつ基本設定の「YouTube の煽る動画タイトルを非表示にする」を ON にしている場合のみ、ローカル正規表現で除外されなかった YouTube 動画カードのサムネイル画像（`i.ytimg.com` の `mqdefault.jpg` 320×180）を拡張機能が取得し、判定のため直接 Liquid AI API へ送信します。共有中継（キー未設定）利用時や、同設定が OFF のとき、シークレットタブのキャッシュ保存には使用しません。

## 7. お問い合わせ

<https://github.com/atemizu/itoyomi/issues> へお寄せください。

---

## English summary

itoyomi (v3.4.1) sends text near the visible area of the page (up to 3,000 characters per item) to an AI provider to judge whether it is intended to attack, belittle, or provoke conflict. On generic pages outside supported sites, it also sends once per page the page URL (origin + path, up to 300 characters), the page title, and the first 6 texts on the page to tell what kind of page it is (not in incognito windows), plus any matching "Words not to count as attacks". Without an API key, requests pass through a shared relay run by the creator on Cloudflare Workers (`jev-relay.ari639590.workers.dev`) to Liquid AI (`api.liquid.ai`); the relay does not store or log what it receives. With your own API key, requests go directly from your browser to the chosen provider — Google (`generativelanguage.googleapis.com`, recommended `gemini-decision-2`), Liquid AI (`api.liquid.ai`), or TypeSafe (`api.typesafe.ai`). Only when you use your own Liquid AI API key AND enable "Hide YouTube clickbait titles", itoyomi fetches YouTube video card thumbnails (`mqdefault.jpg` from `i.ytimg.com`) and sends them directly to Liquid AI alongside the title for clickbait detection (never via the shared relay, and never stored in disk cache or incognito memory cache). No cookies, form inputs, or separate author metadata are sent, though personal information contained in the text, title, or URL itself is sent as part of it. When the explanation of what is sent changes, you are asked to agree again before anything is sent. The shared relay uses a random install ID and a daily HMAC-hashed IP value only to enforce daily limits and deletes them within about 36 hours. This is why the Chrome Web Store page lists "location" data: the IP address is used only for daily limits, never to determine your location. Settings and caches stay in your browser (the cache holds hashes of texts/URLs with their scores and is removed with the extension). Data is never sold or used for advertising. The use of information received from this extension adheres to the Chrome Web Store User Data Policy, including the Limited Use requirements. Nothing is sent until you press "Agree and start" after installation, or while the extension is turned off. Contact: <https://github.com/atemizu/itoyomi/issues>
