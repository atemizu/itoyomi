---
title: itoyomi プライバシーポリシー
---

# itoyomi プライバシーポリシー

最終更新: 2026-11-23（3.2.0: ページの URL と題を送るようになったこと、攻撃とみなさない語、無料枠の上限、同意の取り直しを追記）

itoyomi（以下「本拡張機能」）は、ウェブページ上の攻撃・煽り・口論の文を AI で判定して隠すブラウザ拡張機能です。本拡張機能が扱うデータについて説明します。ソースコードは <https://github.com/atemizu/itoyomi> で公開しています。

## 1. 送信するデータ

インストール後、最初に送るものと送り先を表示して同意を求めます。「同意して始める」を押すまで、文は一切送りません。
送るものの説明を変えたときは、更新した方にも説明を出し直し、改めて同意するまで何も送りません（3.2.0 で、ページの URL と題を送るようになったため、3.1.0 までに同意した方にも同意をお願いしています）。

判定のため、次のものを送信します。

- 開いているページのうち画面の近く（上下 1 画面ぶん）にある投稿・段落の文（1 件あたり最大 3,000 字）。
- ページの種類（掲示板・小説・辞書など）を見分けるため、ページごとに 1 回、ページの URL（「#」より後ろと、共有・追跡用の印を落としたもの。最大 300 字）、ページの題（最大 200 字）、そのページで最初に拾った文 6 件（合わせて最大 900 字）。シークレットウィンドウでは送りません。
- 設定の「攻撃とみなさない語」に入れた語のうち、送る文に入っている語（その語だけでは悪口に数えないよう、問いに注を足すため）。

送り先は次のとおりです。

- **無料枠（API キー未設定・既定）**: 開発者が運営する中継（Cloudflare Workers、`jev-relay.ktjz8fmk7w.workers.dev`）を経由して、TypeSafe（`api.typesafe.ai`）に送信します。判定の問いの文は中継が組みます。
- **自分の API キーを設定した場合**: 中継を通らず、直接 TypeSafe に送信します。

上に書いたもの以外（Cookie・入力欄の中身、投稿者名などの付随情報）を別に付けて送ることはありません。ただし、文や題そのものに名前などの個人情報が含まれている場合は、その一部として送信されます。URL にも、ページによっては検索語などが含まれます。

## 2. 中継での扱い

開発者が内容を見られないよう、中継は受け取った文・URL・題・語を保存せず、ログにも出さない作りにしています（`relay/src/core.js`）。ただし、実際に動いている中継が公開コードと同一かどうかは、利用者の側からは確認できません。

無料枠の 1 日の上限を管理するため、中継は次の値を使います。

- 拡張機能ごとのランダムな ID（入れ直すまで同じ値）
- IP アドレスから日ごとに作ったハッシュ値（元の IP アドレスは保存しません）

これらはその日の利用量の管理にだけ使い、約 36 時間で消去します。無料枠には、1 人 1 日の上限（目安は 3,000〜4,000 件ほど。話題の判定を入れると 1 文に 2 回分、ページの種類は 1 ページに 1 回分を使います）と、無料枠の全体の 1 日の上限があり、届くとその日（日本時間の午前 9 時まで）は止まります。

Chrome ウェブストアのページで、本拡張機能が「位置情報」を扱うと表示されているのは、このためです。IP アドレスは 1 日の上限の管理だけに使い、地域の推定など位置を知る目的には使いません。

## 3. 端末内に保存するデータ

設定、今日の利用件数、API キー（任意）、上記のランダムな ID、判定結果の覚え書き（文のハッシュと点数。ページの種類は、ページの URL のハッシュと点数）は、お使いのブラウザの中（`chrome.storage.local` と IndexedDB）にだけ保存し、開発者には送りません。URL のハッシュから元の URL は読めませんが、ある URL を開いたかどうかは、同じハッシュを作れば確かめられます。覚え書きは、拡張機能を消すと一緒に消えます。

## 4. 第三者

- **TypeSafe**: 文の判定を行います。送信された文の取り扱いは、TypeSafe の規約とプライバシーポリシーに従います。
- **Cloudflare**: 中継を動かす基盤です。

データの販売、広告への利用、判定以外の目的での利用はしません。

本拡張機能によるユーザーデータの利用は、[Chrome Web Store ユーザーデータに関するポリシー](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq)（Limited Use の要件を含む）に従います。

## 5. 対象外にするサイト

メール・チャット・AI チャット・銀行・証券・納税などのサイトは、既定で「使わないサイト」に入れてあり、文を送りません。それ以外のサイトでも、パスワード欄のあるページや銀行・ログインらしいホスト名は自動で避けますが、すべてを見分けられるわけではありません。見られたくない文が出るサイトは、設定の「使わないサイト」に追加してください。

## 6. 無料枠の終了

無料枠は、実験として開発者が利用料を負担しているもので、予告なく終了することがあります。

## 7. お問い合わせ

<https://github.com/atemizu/itoyomi/issues> へお寄せください。

---

## English summary

itoyomi sends text near the visible area of the page (up to 3,000 characters per item) to TypeSafe (`api.typesafe.ai`) to judge whether it is hostile. Since version 3.2.0 it also sends, once per page, the page URL (without the part after "#" and tracking parameters, up to 300 characters), the page title and the first 6 texts on the page, to tell what kind of page it is (not in incognito windows), and any of your "Words not to count as attacks" that the text contains. By default everything passes through a relay run by the developer on Cloudflare Workers; the relay does not store or log what it receives. With your own API key, it goes directly to TypeSafe. No cookies, form inputs or separate author metadata are sent, though personal information contained in the text, title or URL itself is sent as part of it. When the explanation of what is sent changes, you are asked to agree again before anything is sent. The relay uses a random install ID and a daily hashed IP value only to enforce daily limits and deletes them within about 36 hours. This is why the Chrome Web Store page lists "location" data: the IP address is used only for daily limits, never to determine your location. Settings and caches stay in your browser (the cache holds hashes of texts and, for page types, hashes of page URLs, with their scores; a URL hash does not reveal the URL, but someone with access to your browser could check whether a given URL was visited by hashing it; the cache is removed with the extension). Data is never sold or used for advertising. The use of information received from this extension adheres to the Chrome Web Store User Data Policy, including the Limited Use requirements. Nothing is sent until you press "Agree and start" after installation. The free tier has a daily limit per person and an overall daily limit, and stops for the day when they are reached. It is an experiment funded by the developer and may end without notice. Contact: <https://github.com/atemizu/itoyomi/issues>
