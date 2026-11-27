// 既定で「使わないサイト」。個人的な文面が出る所。content.js（ふつうのスクリプト）と jev.js（モジュール）の両方が読む。
// ---- 画面の言語: 文は _locales/<言語>/messages.json の鍵から引く。表示はブラウザの言語に従う ----
// 読み込みの時点では getMessage を呼ばない（Node のテストでは chrome より先に読まれる）。使う時に引く
const jevI18n = () => (globalThis.chrome && globalThis.chrome.i18n && globalThis.chrome.i18n.getMessage ? globalThis.chrome.i18n : null);
const jevArg = (a) => (a && typeof a === 'object' ? globalThis.jevMsg(a) : String(a ?? ''));
// 差し込みは $1〜$9（9 個まで）。鍵が無いときは ''
// 引いた文は、差し込みの所に印を入れた形で覚えておく。拡張機能を読み込み直したあとの古いタブでは getMessage が投げるので、覚えた形から作る
const jevMarks = ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => `\u0001${d}`);
const jevTplW = new WeakMap(); // chrome.i18n ごとに覚える（テストで言語の束を差し替えても混ざらない）
globalThis.jevT = (key, ...args) => {
  const i = jevI18n(); if (!i) return '';
  let c = jevTplW.get(i); if (!c) jevTplW.set(i, c = new Map());
  let tpl = c.get(key);
  if (tpl === undefined) { try { tpl = i.getMessage(key, jevMarks) || ''; c.set(key, tpl); } catch { return ''; } }
  return tpl ? tpl.replace(/\u0001([1-9])/g, (m0, d) => jevArg(args[Number(d) - 1])) : '';
};
// 数の入る文: 鍵_one / 鍵_other。その束の pluralLocale の決まりで one なら _one、ほか（two・few・many・zero）は全部 _other
globalThis.jevPlural = (n) => { let c = 'other'; try { c = new Intl.PluralRules(globalThis.jevT('pluralLocale') || 'en').select(Number(n)); } catch {} return c === 'one' ? 'one' : 'other'; };
globalThis.jevTn = (key, n, ...args) => globalThis.jevT(`${key}_${globalThis.jevPlural(n)}`, ...args);
globalThis.jevLang = () => { const i = jevI18n(); try { return (i && i.getUILanguage && i.getUILanguage()) || 'ja'; } catch { return 'ja'; } };
// 失敗・休みの文は値で持つ: { code, args, n }（n があれば数の形を選ぶ。args の中に別の値を入れてよい）。文にするのは出す側
globalThis.jevM = (code, args = [], n) => (n === undefined ? { code, args } : { code, args, n });
// 値 → 文。前の版が保存した日本語の文字列は、そのまま出す
globalThis.jevMsg = (m) => (typeof m === 'string' ? m : !m || !m.code ? '' : m.n !== undefined ? globalThis.jevTn(m.code, m.n, ...(m.args || [])) : globalThis.jevT(m.code, ...(m.args || [])));
// 無料枠が戻る時刻（中継の 1 日は UTC で切り替わる）。日本語の文では使わない
globalThis.jevResetTime = (now = Date.now()) => { try { return new Date((Math.floor(now / 86400e3) + 1) * 86400e3).toLocaleTimeString(globalThis.jevLang(), { hour: 'numeric', minute: '2-digit' }); } catch { return ''; } };
// 1 日の上限で止まった文を聞き直す時刻: 手元の日付が変わる時刻（自分のキーの 1 日）と、UTC の日付が変わる時刻（無料枠の 1 日 = 日本時間の午前 9 時）の早いほう。
// まだ止まっていれば、その時にもう一度ここで次の時刻を決める（上限の確かめは背景の手元で済み、送りはしない）
globalThis.jevNextDayAt = (now = Date.now()) => {
  const n = new Date(now);
  const local = new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1, 0, 0, 5).getTime();
  const utc = (Math.floor(now / 86400e3) + 1) * 86400e3 + 5000;
  return Math.min(local, utc);
};
// ページ側で判定に失敗した要素の次の手: 'retry' = 少し置いて聞き直す / 'stop' = 設定が変わるまで聞かない。
// 1 つの要素につき JEV_PAGE_TRIES 回まで（流れるコメントの 3 回と同じ）。キーなし・上限（fatal）はここに来ない（日付が変わるのを待つ）
globalThis.JEV_PAGE_TRIES = 3;
globalThis.jevAfterFail = (tries) => (tries >= globalThis.JEV_PAGE_TRIES ? 'stop' : 'retry');
// 3 つの名前をつなぐ（区切りは鍵 sepNames。日本語は「・」）
globalThis.jevJoin = (names) => names.join(globalThis.jevT('sepNames') || '・');
// chrome.i18n が無い所（Node のテスト・確かめ用の束）で、messages.json から同じ形の getMessage を作る
globalThis.jevI18nShim = (msgs, lang = 'ja') => ({
  getUILanguage: () => lang,
  getMessage: (key, subs) => {
    const e = msgs && msgs[key];
    if (!e) return '';
    const s = Array.isArray(subs) ? subs : subs === undefined ? [] : [subs];
    const t = e.message.replace(/\$([A-Za-z0-9_@]+)\$/g, (m0, name) => { const p = e.placeholders && e.placeholders[name.toLowerCase()]; return p ? p.content : ''; });
    return t.replace(/\$(\$|[1-9])/g, (m0, d) => (d === '$' ? '$' : String(s[Number(d) - 1] ?? '')));
  },
});
// html の文を埋める: data-i18n（textContent）・data-i18n-placeholder・data-i18n-title。data-i18n-args は差し込む名前の鍵（カンマ区切り）。
// 鍵が引けないとき（拡張機能の外）は、html に直書きの日本語のまま
globalThis.jevApplyI18n = (root) => {
  const args = (el) => (el.dataset.i18nArgs ? el.dataset.i18nArgs.split(',').map((k) => globalThis.jevT(k)) : []);
  for (const el of root.querySelectorAll('[data-i18n]')) { const t = globalThis.jevT(el.dataset.i18n, ...args(el)); if (t) el.textContent = t; }
  for (const el of root.querySelectorAll('[data-i18n-placeholder]')) { const t = globalThis.jevT(el.dataset.i18nPlaceholder); if (t) el.placeholder = t; }
  for (const el of root.querySelectorAll('[data-i18n-title]')) { const t = globalThis.jevT(el.dataset.i18nTitle); if (t) el.title = t; }
  if (root.documentElement && jevI18n()) root.documentElement.lang = globalThis.jevLang();
};

globalThis.JEV_DEFAULT_EXCLUDE = [
  'mail.google.com', 'outlook.live.com', 'outlook.office.com', 'mail.yahoo.co.jp', 'proton.me', 'icloud.com',
  'docs.google.com', 'drive.google.com', 'calendar.google.com', 'keep.google.com', 'messages.google.com',
  'chat.google.com', 'meet.google.com', 'accounts.google.com', 'myaccount.google.com',
  'web.whatsapp.com', 'web.telegram.org', 'messenger.com', 'slack.com', 'discord.com', 'teams.microsoft.com',
  'chatwork.com', 'zoom.us', 'notion.so', 'dropbox.com', 'onedrive.live.com', 'sharepoint.com', 'atlassian.net',
  'moneyforward.com', 'freee.co.jp', 'chatgpt.com', 'claude.ai', 'gemini.google.com', 'console.typesafe.ai',
  // ここから下は 3.0.0 で足した分（新しく足すときは必ず末尾に。途中に入れると、使っている人に届かない）
  'cloud.microsoft', 'office365.com', 'office.com', 'teams.live.com', 'fastmail.com', 'tuta.com',
  'copilot.microsoft.com', 'perplexity.ai', 'grok.com', 'poe.com', 'aistudio.google.com', 'notebooklm.google.com',
  'paypal.com', 'wise.com', 'notion.com', 'box.com',
  'mufg.jp', 'smbc.co.jp', 'mizuhobank.co.jp', 'sbisec.co.jp', 'monex.co.jp', 'rakuten-sec.co.jp',
  'smbc-card.com', 'rakuten-card.co.jp', 'saisoncard.co.jp', 'nta.go.jp', 'nenkin.go.jp',
];
// 既定の「使うサイト」。投稿 1 件を正確に取る規則がある所（content.js の SITES）。ここに足したホストは、規則が無くても自動検出で使う。
// 新しく足すときは末尾に（siSeen を持つ人にも届く）。
globalThis.JEV_DEFAULT_SITES = [
  'x.com', 'twitter.com', 'bsky.app', 'youtube.com', 'nicovideo.jp', 'reddit.com', 'news.yahoo.co.jp',
  '5ch.net', '5ch.io', 'open2ch.net', 'news.ycombinator.com', 'threads.com', 'threads.net', 'togetter.com',
  'store.steampowered.com', // 15 件目（はじめの 14 件のあとに足した。前の版から上げた人にも、下の jevSites で届く）
];
// 前の版は siSeen を「使うサイト」の欄を触ったときだけ保存していた。siSeen の無い保存済みの設定は、ここまで（はじめの 14 件）を見たものとして扱う
globalThis.JEV_SITES_BASE = 14;
globalThis.jevSites = (s) => (s && s.sitesUser && Array.isArray(s.sites) ? s.sites : []);
// 既定のしきい値。3.0.1 までは 0.7 だった。設定は丸ごと保存されるので、保存済みの 0.7 が「既定のまま」か「自分で選んだ」かは
// 区別できない。3.0.2 からは、つまみを動かしたときに thUser の印を付ける。印の無い 0.7 は既定のままと見なして、新しい既定に合わせる。
globalThis.JEV_THRESHOLD = 0.5;
globalThis.jevThreshold = (s) => (s && typeof s.threshold === 'number' && (s.thUser || s.threshold !== 0.7) ? s.threshold : globalThis.JEV_THRESHOLD);
globalThis.JEV_MODE = 'remove';
globalThis.jevMode = (s) => (s && (s.mode === 'collapse' || s.mode === 'remove') && (s.modeUser || s.mode !== 'collapse') ? s.mode : globalThis.JEV_MODE);
globalThis.JEV_DEFAULT_BASE = 34; // 2.x までの既定の数（exSeen を持たない古い設定は、ここまでを見たものとして扱う）
// 保存された一覧に、その人がまだ見ていない既定を足す（自分で外した既定は戻さない）
globalThis.jevExclude = (s) => {
  const D = globalThis.JEV_DEFAULT_EXCLUDE;
  if (!s || !Array.isArray(s.exclude)) return D;
  const seen = new Set(Array.isArray(s.exSeen) ? s.exSeen : D.slice(0, globalThis.JEV_DEFAULT_BASE));
  const add = D.filter((h) => !seen.has(h) && !s.exclude.includes(h));
  return add.length ? [...s.exclude, ...add] : s.exclude;
};

// 1 日の上限の欄の読み方: 整数だけ。全角の数字・区切りは半角にそろえ、数字のあいだの , . 空白 _ ' は桁の区切りとして読む
// （20,000・２０，０００・２０、０００・5.000・5 000 = 5000）。区切りは 3 桁ごと（インド式の 2 桁ごとも）のときだけ。読めない値（abc・5.5・空・0 以下）は null
globalThis.jevParseLimit = (v) => {
  const t = String(v ?? '').normalize('NFKC').trim();
  const sep = "[,.\\s_'\u2019\u3001\u3002]"; // 、。= 日本語入力のままの , .
  if (!/^\d+$/.test(t) && !new RegExp(`^\\d{1,3}(?:${sep}\\d{3})+$`).test(t) && !new RegExp(`^\\d{1,2}(?:${sep}\\d{2})*${sep}\\d{3}$`).test(t)) return null;
  const n = Number(t.replace(/\D/g, ''));
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
};

// ミュートする語: 2 字以上・重複なし・200 語まで。一致は部分一致で、英字の大文字小文字は区別しない。
globalThis.jevMuteWords = (list) => [...new Set((Array.isArray(list) ? list : []).map((w) => String(w).trim().slice(0, 50)).filter((w) => [...w].length >= 2))].slice(0, 200);
// 文に入っている最初の語を返す（無ければ ''）。words は jevMuteWords を通したもの
globalThis.jevMuteHit = (text, words) => { if (!words || !words.length) return ''; const t = text.toLowerCase(); for (const w of words) if (t.includes(w.toLowerCase())) return w; return ''; };
// 許可する語: 整え方と当たりはミュートの語と同じ（2 字以上・部分一致・英字の大文字小文字を区別しない）
globalThis.jevAllowWords = (list) => globalThis.jevMuteWords(list);
globalThis.jevAllowHit = (text, words) => globalThis.jevMuteHit(text, words);
// 当てる前の形（語と、その小文字の写し）。設定が変わったときに 1 回だけ作る
globalThis.jevWordList = (words) => (Array.isArray(words) ? words : []).map((w) => [w, w.toLowerCase()]);
const jevWordHitL = (lower, list) => { for (const [w, l] of list) if (lower.includes(l)) return w; return ''; };
// ミュートの語と許可する語の当たり。ミュートが先（両方に当たればミュート）。{ mute: 語 } / { allow: 語 } / null
globalThis.jevWordStop = (text, muteL, allowL) => {
  if (!muteL.length && !allowL.length) return null;
  const t = String(text).toLowerCase(), m = jevWordHitL(t, muteL);
  if (m) return { mute: m };
  const a = jevWordHitL(t, allowL);
  return a ? { allow: a } : null;
};

// ---- 同意（3.2.0 から版つき） ----
// 説明（送るもの）を変えたら版を上げる。版の違う同意（3.1.0 の consent: true には版が無い）は、まだ同意していないものとして扱い、何も送らない。
// 同意済みかの判定はここ 1 か所（content.js・background.js・popup.js のどれもこれを使う）
globalThis.JEV_CONSENT_VER = 2;
globalThis.jevConsented = (s) => !!s && s.consent === true && s.consentVer === globalThis.JEV_CONSENT_VER;
// 前の版の説明に同意していた（説明が変わったので、取り直す）
globalThis.jevConsentOld = (s) => !!s && s.consent === true && s.consentVer !== globalThis.JEV_CONSENT_VER;

// ---- 攻撃とみなさない語（3.2.0 から無料枠でも。無料枠では中継が注を足す） ----
// 入っている文も AI に送るが、その文の依頼でだけ、どの問いの instructions の末尾にも注を足す（その語だけでは悪口に数えない）。語が無い文には何も足さない。
// 整え方と当たりはミュートの語と同じ（2 字以上・部分一致・英字は大小を区別しない）。当てる順は ミュートの語 → 許可する語 → 攻撃とみなさない語
// 語は注の文の中に引用符でそのまま入るので、二重引用符のたぐい・改行・制御文字・見えない書式の字（向きの印・幅の無い字など）を含む語は使わない。
// 1 語 30 字まで。bad は字の決まり（RegExp の u の形の文字列。中継も写しを持ち、同じ決まりで確かめる）
globalThis.JEV_NOTATTACK = { maxLen: 30, maxHits: 5, bad: '["\u201C\u201D\u201E\u201F\u2033\u2036\uFF02\u00AB\u00BB\u301D\u301E\u301F\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}]' };
globalThis.jevNotAttackWords = ((bad) => (list) => globalThis.jevMuteWords(list).filter((w) => [...w].length <= globalThis.JEV_NOTATTACK.maxLen && !bad.test(w)))(new RegExp(globalThis.JEV_NOTATTACK.bad, 'u'));
// 文に入っている語（設定の並びの順で、先頭の 5 語まで。中継も 5 語まで受ける）
globalThis.jevNotAttackHits = (text, words) => { const t = String(text).toLowerCase(); return (Array.isArray(words) ? words : []).filter((w) => t.includes(String(w).toLowerCase())).slice(0, globalThis.JEV_NOTATTACK.maxHits); };
// 注の文（中継も同じ文を持つ。relay/scripts/sync-questions.mjs が写す）
globalThis.jevNotAttackNote = (words) => {
  const list = words.map((w) => `"${w}"`).join(', ');
  if (words.length > 1) // 2 語以上の形
    return ` Note from the reader: in the reader's own communities, ${list} are used as ordinary in-group words, not as insults. Do not count those words by themselves as hostile, contemptuous, sexual, as taking up a social dispute, or as lumping people together. The post still counts if it attacks, mocks, threatens or stereotypes a person or a group in other ways, including the people those words can refer to.`;
  return ` Note from the reader: in the reader's own communities, ${list} is used as an ordinary in-group word, not as an insult. Do not count that word by itself as hostile, contemptuous, sexual, as taking up a social dispute, or as lumping people together. The post still counts if it attacks, mocks, threatens or stereotypes a person or a group in other ways, including the people the word can refer to.`;
};
// 問いの組の写しに注を足す（定数の組そのものは変えない）
globalThis.jevWithNote = (questions, words) => {
  if (!words || !words.length) return questions;
  const n = globalThis.jevNotAttackNote(words), out = {};
  for (const [k, q] of Object.entries(questions)) out[k] = { ...q, instructions: q.instructions + n };
  return out;
};

// ---- 基本の問いの組: 経路で 2 つある。点数の束は札 qv で組を名乗る（札なし・知らない札は q2） ----
// q2〜q4l = 前の版の組（覚え書きの古い点数の札を読むために残す）/ q5 の組 = 今の組（無料枠も自分のキーも同じ。jev.js の QUESTIONS_SETS_Q5）
// 版を足すときは、ここに行を足す（古い行は消さない。前の版で覚えた点数の札を読むため）。note は版の説明
globalThis.JEV_QSETS = {
  q2: { keys: ['attack', 'divisive', 'quarrel'], names: ['攻撃・侮辱', '煽り・分断', '口論'], short: ['攻撃', '煽り', '口論'],
    note: '3.1.0 までの今の 3 問（中継が 3.1.0 からの依頼に使う）' },
  q3: { keys: ['attack', 'contempt', 'manip'], names: ['攻撃的', '見下し', '操作的'], short: ['攻撃的', '見下し', '操作的'],
    note: '前の版の自分のキーの組。attack は q2 の attack と quarrel をまとめた別の問い。divisive に当たる問いは無い' },
  // 行の種類で組を分けた前の版の組（鍵と名前は q3 と同じ）
  q4: { keys: ['attack', 'contempt', 'manip'], names: ['攻撃的', '見下し', '操作的'], short: ['攻撃的', '見下し', '操作的'],
    note: '流れるコメントと配信のチャット以外（site）。q3 に K（当たらない例）を足したもの' },
  q4n: { keys: ['attack', 'contempt', 'manip'], names: ['攻撃的', '見下し', '操作的'], short: ['攻撃的', '見下し', '操作的'],
    note: 'ニコニコの流れるコメント（kind が nico）。q4 の頭の 1 文を A（a2）に替え、当たらない例を足したもの' },
  q4l: { keys: ['attack', 'contempt', 'manip'], names: ['攻撃的', '見下し', '操作的'], short: ['攻撃的', '見下し', '操作的'],
    note: 'YouTube の配信のチャット（content.js の live の規則）。q4 の頭の 1 文を L1 に替え、当たらない例を足したもの' },
  // 今の組: 見下し（contempt）を外し、包み紙の問い w4（wrap）を足した。流れるコメント・配信のチャット（チェック切）は、ほかの視聴者への罵り（vp）も。
  // main = ふつうの決まり（利用者のしきい値と比べる最大）と、話題の行の「攻撃的な文を隠す」の門で見る鍵。wrap と vp は入れない（それぞれ決まった線で見る。jevVerdict）
  q5: { keys: ['attack', 'manip', 'wrap'], main: ['attack', 'manip'], names: ['攻撃的', '操作的', 'ごまかした攻撃'], short: ['攻撃的', '操作的', 'ごまかした攻撃'],
    note: 'ほかの組に当たらない行（site・汎用の検出）。q4 から contempt を外し、wrap（包み紙 w4）を足したもの' },
  q5n: { keys: ['attack', 'manip', 'wrap', 'vp'], main: ['attack', 'manip'], names: ['攻撃的', '操作的', 'ごまかした攻撃', 'ほかの視聴者への罵り'], short: ['攻撃的', '操作的', 'ごまかした攻撃', 'ほかの視聴者への罵り'],
    note: 'ニコニコの流れるコメント（チェック「冗談を表示させやすくする」が切）。q5 の頭の 1 文を q4n と同じ文に替え、当たらない例を足し、vp を足したもの' },
  q5l: { keys: ['attack', 'manip', 'wrap', 'vp'], main: ['attack', 'manip'], names: ['攻撃的', '操作的', 'ごまかした攻撃', 'ほかの視聴者への罵り'], short: ['攻撃的', '操作的', 'ごまかした攻撃', 'ほかの視聴者への罵り'],
    note: 'YouTube の配信のチャット（チェック切）。q5 の頭の 1 文を q4l と同じ文に替え、当たらない例を足し、vp を足したもの' },
  q5nj: { keys: ['attack', 'manip', 'wrap'], main: ['attack', 'manip'], names: ['攻撃的', '操作的', 'ごまかした攻撃'], short: ['攻撃的', '操作的', 'ごまかした攻撃'],
    note: '流れるコメント（チェック入）。q5n の攻撃的の当たらない例に淫夢の呼び名・画面の人物へのいじりを足し（attack_j）、vp を外したもの' },
  q5lj: { keys: ['attack', 'manip', 'wrap'], main: ['attack', 'manip'], names: ['攻撃的', '操作的', 'ごまかした攻撃'], short: ['攻撃的', '操作的', 'ごまかした攻撃'],
    note: '配信のチャット（チェック入）。q5l の攻撃的に q5nj と同じ足しをし、vp を外したもの' },
  q5f: { keys: ['attack', 'manip', 'wrap'], main: ['attack', 'manip'], names: ['攻撃的', '操作的', 'ごまかした攻撃'], short: ['攻撃的', '操作的', 'ごまかした攻撃'],
    note: '作品の本文（F1。AO3 の章の本文の規則か、ページの種類が fiction）。q5 の頭の 1 文を F1 に替えたもの' },
  q5r: { keys: ['attack', 'manip', 'wrap'], main: ['attack', 'manip'], names: ['攻撃的', '操作的', 'ごまかした攻撃'], short: ['攻撃的', '操作的', 'ごまかした攻撃'],
    note: '辞書・百科事典のページ（ページの種類が reference）。q5 の頭の 1 文を REF に替えたもの' },
  q5g: { keys: ['attack', 'manip', 'wrap'], main: ['attack', 'manip'], names: ['攻撃的', '操作的', 'ごまかした攻撃'], short: ['攻撃的', '操作的', 'ごまかした攻撃'],
    note: 'ゲーム・アニメの wiki やファンの百科事典のページ（ページの種類が fandom）。q5 の頭の 1 文を FAN に替えたもの' },
};
// 経路ごとの版（relay は jev.js の QUESTION_VERSION と同じ値。テストで止める）と、版の順（古い → 新しい。控え直しの向きに使う）
// 版を上げるときは、JEV_QSETS に行を足し、JEV_QV.direct・JEV_QKIND を変え、JEV_QGROUPS の末尾に組を足す（ここ 1 か所）
globalThis.JEV_QV = { relay: 'q2', direct: 'q5' }; // direct は site（ふつうの行）の版
// 自分のキーの経路での、行の種類ごとの版。知らない種類は site
// site = ふつうの行 / nico = 流れるコメント / live = 配信のチャット / nicoj・livej = その 2 つでチェック「冗談を表示させやすくする」が入 /
// fic = 作品の本文 / ref = 辞書・百科事典のページ / fan = ゲーム・アニメの wiki やファンの百科事典のページ
globalThis.JEV_QKIND = { site: 'q5', nico: 'q5n', live: 'q5l', nicoj: 'q5nj', livej: 'q5lj', fic: 'q5f', ref: 'q5r', fan: 'q5g' };
globalThis.jevKind = (k) => (typeof k === 'string' && Object.hasOwn(globalThis.JEV_QKIND, k) ? k : 'site'); // constructor・__proto__ などは通さない
// 3.2.0 から、無料枠（中継）でも自分のキーと同じ組を聞く（中継が同じ写しを持つ）。だから経路によらず、行の種類で組が決まる。
// JEV_QV.relay（q2）は、3.1.0 までの { text } の依頼で中継が聞く組（札の無い古い点数を読むとき）
globalThis.jevQvFor = (_route, kind) => globalThis.JEV_QKIND[globalThis.jevKind(kind)];
// 版の順位（控え直しの向き）。同じ組の中は同じ順位（q4・q4n・q4l どうしでは控え直さない）。JEV_QORDER はその並べ（direct が最後）
globalThis.JEV_QGROUPS = [['q2'], ['q3'], ['q4n', 'q4l', 'q4'], ['q5n', 'q5l', 'q5nj', 'q5lj', 'q5f', 'q5r', 'q5g', 'q5']];
globalThis.JEV_QORDER = globalThis.JEV_QGROUPS.flat();
globalThis.jevQrank = (qv) => globalThis.JEV_QGROUPS.findIndex((g) => g.includes(qv || 'q2'));
globalThis.jevQvNorm = (qv) => (globalThis.JEV_QSETS[qv] ? qv : globalThis.JEV_QV.relay); // 札なし・知らない札は q2
globalThis.jevQset = (qv) => globalThis.JEV_QSETS[globalThis.jevQvNorm(qv)];
// ふつうの決まり・話題の行の門で見る鍵（q5 系は attack・manip。それより前の組は 3 つ全部）
globalThis.jevMainKeys = (qv) => { const q = globalThis.jevQset(qv); return q.main || q.keys; };
// 組の中の鍵 → 名前（短い名前は short: true）
// 画面の名前は鍵（cat_<版>_<鍵>・catS_<版>_<鍵>）から引く。表の日本語は書き出しと、鍵が引けないときのため
globalThis.jevCatName = (qv, k, short = false, custom = null) => {
  if (qv === 'custom') {
    const hit = Array.isArray(custom) && custom.find((q) => q.key === k);
    return (hit && hit.label) || k;
  }
  const v = globalThis.jevQvNorm(qv), t = globalThis.jevT(`${short ? 'catS' : 'cat'}_${v}_${k}`);
  if (t) return t;
  const q = globalThis.jevQset(v), i = q.keys.indexOf(k); return i < 0 ? k : (short ? q.short : q.names)[i];
};
// カスタム問い（高度な設定）の正規化。空や不正なら null（既定の問いを使う）
globalThis.jevCustomQuestions = (list) => {
  if (!Array.isArray(list) || !list.length) return null;
  const out = [], seen = new Set();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const key = String(item.key || '').trim().replace(/[^a-zA-Z0-9_]/g, '');
    const instructions = String(item.instructions || '').trim();
    if (!key || !instructions || seen.has(key)) continue;
    seen.add(key);
    out.push({
      key,
      label: String(item.label || '').trim() || key,
      instructions,
      trueCriteria: String(item.trueCriteria || '').trim(),
      falseCriteria: String(item.falseCriteria || '').trim(),
    });
  }
  return out.length ? out : null;
};
// 話題・ページ種類のカスタム質問文（{ [key]: instructions }）を正規化
globalThis.jevCustomInstructions = (map, allowedKeys) => {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return null;
  const out = {};
  let has = false;
  for (const k of allowedKeys || []) {
    const v = typeof map[k] === 'string' ? map[k].trim() : '';
    if (v) { out[k] = v; has = true; }
  }
  return has ? out : null;
};
// 分類のチェックの保存値を読む。知っている鍵だけ（今の組で外した contempt は読まない）。既定は全部 入
globalThis.JEV_CAT_KEYS = ['attack', 'divisive', 'quarrel', 'manip', 'wrap', 'vp'];
globalThis.jevCats = (c) => Object.fromEntries(globalThis.JEV_CAT_KEYS.map((k) => [k, !(c && c[k] === false)]));
globalThis.jevCatNames = (qv) => globalThis.jevQset(qv).keys.map((k) => globalThis.jevCatName(qv, k));

// ---- 話題のチェックリスト（試作。入にした話題だけ、文 1 件につき依頼が 1 回増える） ----
// [鍵, 短い呼び名（点数・隠した所の 1 行に使う）, 行の名前（ポップアップの行）]
// 鍵の並び順は、覚え書きの配列と jev.js の TOPIC_QUESTIONS の並びでもある。並びや問いを変えたら jev.js の TOPIC_VERSION を上げる
globalThis.JEV_TOPICS = [
  ['celeb', '有名人の悪い話', '芸能・有名人に関するネガティブな投稿'],
  ['politics', '政治の話', '政治にまつわる攻撃的・分断的な投稿'],
  ['social', '意見の割れる話題', '意見が分かれる社会的話題そのもの'],
  ['conspiracy', '陰謀論', '陰謀論'], ['lewd', '下ネタ', '下ネタ'], ['lump', '人をひとくくりにして下げる話', '人をひとくくりにして下げる話'], // t6 から、下げる・からかうひとくくりだけ（ほめる・中立のものは当てない） // t5で gossip（人のうわさ話）を外した（保存された設定の gossip は読まない）
  ['spam', '荒らし・連投', '荒らし・意味のない連投'], // t3 で足した。新しい行は必ず末尾に（覚え書きの配列の並びがずれないように）
];
// 仮の値: hit = その話題だと見なす点数 / base =「攻撃的な文を隠す」のとき、その点数の束の組（q2 / q3）の 3 つの最大がこれ以上なら隠す
globalThis.JEV_TOPIC = { hit: 0.6, base: 0.55 }; // base は t5から 0.55（E2。t4 は 0.45、t3 までは 0.3）
// 話題ごとの設定: 'off' 切 / 'strict' この話題の攻撃的な文を隠す / 'hide' この話題を丸ごと隠す
globalThis.JEV_TOPIC_MODE = { hide: 'この話題を丸ごと隠す', strict: 'この話題の攻撃的な文を隠す', off: '切' };
// 選べる形が決まっている行。政治は「丸ごと隠す」を出さない（速報や穏やかな政治の文は隠さない）
// 荒らし・連投は「丸ごと隠す」だけ（荒らしに「攻撃的な文だけ」は意味が薄い。保存値が strict なら切と読む）
globalThis.JEV_TOPIC_ONLY = { politics: ['strict'], spam: ['hide'] };
globalThis.jevTopicModes = (k) => globalThis.JEV_TOPIC_ONLY[k] || ['hide', 'strict'];
// 保存された値を読む。選べない形が保存されていたら読み替える（政治の hide は strict、荒らしの strict は off。読み替えはここ 1 か所）
globalThis.jevTopicSet = (t) => {
  const o = {};
  for (const [k] of globalThis.JEV_TOPICS) {
    const v = t && (t[k] === 'strict' || t[k] === 'hide') ? t[k] : 'off', ok = globalThis.jevTopicModes(k);
    o[k] = v === 'off' || ok.includes(v) ? v : ok.includes('strict') ? 'strict' : 'off';
  }
  return o;
};
globalThis.jevTopicsOn = (set) => !!set && Object.values(set).some((v) => v !== 'off');
// 話題で隠すか。隠すなら { topic, score, mode, cat, max, qv }（当たった中で点数のいちばん高い話題。cat と max は、点数の束の組の 3 つでいちばん高い分類とその点数）、隠さないなら null
globalThis.jevTopicHit = (scores, topics, set) => {
  if (!scores || !topics || !set) return null;
  const { hit, base } = globalThis.JEV_TOPIC;
  const isCustom = scores.qv === 'custom';
  const qv = isCustom ? 'custom' : globalThis.jevQvNorm(scores.qv);
  const keys = isCustom ? Object.keys(scores).filter((k) => k !== 'qv' && typeof scores[k] === 'number') : globalThis.jevMainKeys(qv);
  let cat = keys[0];
  for (const c of keys.slice(1)) if (scores[c] > scores[cat]) cat = c;
  const max = cat ? scores[cat] : 0; // 分類のチェックを外していても、組の 3 つ全部で見る
  let best = null;
  for (const [k] of globalThis.JEV_TOPICS) {
    const mode = set[k], v = topics[k];
    if ((mode !== 'strict' && mode !== 'hide') || !(v >= hit)) continue;
    if (mode === 'strict' && !(max >= base)) continue;
    if (!best || v > best.score) best = { topic: k, score: v, mode, cat, max, qv };
  }
  return best;
};
// ---- 隠すかの決まり（ページの content.js とポップアップの「文で試す」は、どちらもここを通る） ----
// 見る順: ふつうの決まり → 包み紙の決まり → ほかの視聴者への罵り → 話題の行。どれにも当たらなければ隠さない
// 包み紙: wrap が JEV_WRAP.wrap 以上で、かつ attack と話題の lump の大きいほうが JEV_WRAP.with 以上。wrap だけでは隠さない。
// 話題を聞いていない文（話題が全部 切・話題の依頼が失敗した文）は lump が無いので、attack だけを相手にする（話題の依頼は足さない）
globalThis.JEV_WRAP = { wrap: 0.8, with: 0.1 }; // 利用者のしきい値とは別の、決まった値
// ほかの視聴者への罵り（vp）: 流れるコメント・配信のチャット（チェック「冗談を表示させやすくする」が切）の組だけにある問い。
// vp が JEV_VP.vp 以上なら隠す。ふつうの決まりの最大にも、話題の行の門にも入れない。チェック入の組には vp が無い（聞かない）
globalThis.JEV_VP = { vp: 0.7 };
globalThis.jevWrapHit = (scores, topics, settings) => {
  if (!scores || !settings || (settings.cats && settings.cats.wrap === false)) return null;
  if (!globalThis.jevQset(scores.qv).keys.includes('wrap') || !(scores.wrap >= globalThis.JEV_WRAP.wrap)) return null;
  const lump = topics && typeof topics.lump === 'number' ? topics.lump : null;
  const partner = lump === null ? scores.attack : Math.max(scores.attack, lump);
  if (!(partner >= globalThis.JEV_WRAP.with)) return null;
  return { score: scores.wrap, partner, lump: lump !== null };
};
// 隠すか: { hide, by, top, score, qv, … }。by は jev（ふつうの決まり）・wrap（包み紙）・vp（ほかの視聴者への罵り）・topic（話題の行。th に jevTopicHit の答え）
globalThis.jevVerdict = (scores, topics, settings, pt = '') => {
  if (scores && scores.qv === 'custom') {
    let top = null, score = 0;
    for (const [c, v] of Object.entries(scores)) {
      if (c !== 'qv' && typeof v === 'number' && v > score) { top = c; score = v; }
    }
    if (top !== null && score >= settings.threshold) return { hide: true, by: 'jev', top, score, qv: 'custom' };
    const h = globalThis.jevTopicHit(scores, topics, settings.topics);
    if (h) return { hide: true, by: 'topic', top, score: h.score, topic: h.topic, th: h, qv: 'custom' };
    return { hide: false, by: 'jev', top, score, qv: 'custom' };
  }
  const qv = globalThis.jevQvNorm(scores && scores.qv);
  let top = null, score = 0;
  for (const c of globalThis.jevMainKeys(qv)) if (settings.cats[c] && scores[c] > score) { top = c; score = scores[c]; }
  if (top !== null && score >= settings.threshold) return { hide: true, by: 'jev', top, score, qv };
  const w = globalThis.jevWrapHit(scores, topics, settings);
  if (w) return { hide: true, by: 'wrap', top: 'wrap', score: w.score, qv, partner: w.partner };
  if (globalThis.jevQset(qv).keys.includes('vp') && !(settings.cats && settings.cats.vp === false) && scores.vp >= globalThis.JEV_VP.vp) return { hide: true, by: 'vp', top: 'vp', score: scores.vp, qv };
  // 辞書・百科事典（q5r）や小説本文（q5f）を自分で開いて読んでいるときは、「話題で隠す」で記事が穴あきにならないようにする
  if (qv !== 'q5r' && qv !== 'q5f') {
    // ニュース記事・ニュース見出し一覧（pt === 'news'）では、事実報道（スパイ・企業計画・諜報など）が「陰謀論」で誤爆しやすいため、
    // ニュースページ上の conspiracy は「攻撃的な文を隠す（strict）」相当として扱う
    const tset = pt === 'news' && settings.topics && settings.topics.conspiracy === 'hide'
      ? { ...settings.topics, conspiracy: 'strict' }
      : settings.topics;
    const h = globalThis.jevTopicHit(scores, topics, tset);
    if (h) return { hide: true, by: 'topic', top, score: h.score, topic: h.topic, th: h, qv };
  }
  return { hide: false, by: 'jev', top, score, qv };
};
// ---- ページの種類（P）: 種類の点数 → { pt: 種類の名前, kind: 基本の組の種類 }。この順で見る（いちばん先に掲示板・コメント欄・SNS） ----
// discussion 0.6 以上 → ふつうの問い / fiction → 作品の本文（F1）/ fandom → wiki・ファンの百科事典（FAN）/ reference → 辞書・百科事典（REF）/ news → ニュース（ふつうの問い＋pt='news'）
globalThis.JEV_PAGE = { hit: 0.6, order: [['discussion', 'site'], ['fiction', 'fic'], ['fandom', 'fan'], ['reference', 'ref'], ['news', 'site']] };
globalThis.jevPageKind = (ps) => {
  if (!ps || typeof ps !== 'object') return { pt: '', kind: 'site' };
  for (const [k, kind] of globalThis.JEV_PAGE.order) if (ps[k] >= globalThis.JEV_PAGE.hit) return { pt: k, kind };
  return { pt: 'none', kind: 'site' };
};
// 短い呼び名（tv を渡すと、その版の名前の鍵 topic_<版>_<鍵> を先に見る。古い版 t1 は名前が違う）
globalThis.jevTopicLabel = (k, tv) => (tv && globalThis.jevT(`topic_${tv}_${k}`)) || globalThis.jevT(`topic_${k}`) || (globalThis.JEV_TOPICS.find((x) => x[0] === k) || [k, k])[1];
globalThis.jevTopicRow = (k) => globalThis.jevT(`topicRow_${k}`) || (globalThis.JEV_TOPICS.find((x) => x[0] === k) || [k, k, k])[2]; // ポップアップの行の名前
globalThis.jevTopicModeName = (m) => globalThis.jevT(`topicMode_${m}`) || globalThis.JEV_TOPIC_MODE[m] || m;
// 話題で隠した理由の言い方（隠した所の 1 行と「文で試す」で同じ文を使う）。分類の名前は、束の組（h.qv）の名前
globalThis.jevTopicWhy = (h) => (h.mode === 'strict'
  ? globalThis.jevT('why_topicStrict', globalThis.jevTopicLabel(h.topic), globalThis.jevCatName(h.qv, h.cat), Math.round(h.max * 100))
  : globalThis.jevT('why_topicHide', globalThis.jevTopicLabel(h.topic)));

// ---- このページで動いているか: ページのトップの枠が名乗る状態と、その言い方 ----
globalThis.JEV_STATE = {
  on: 'このページで動いています',
  consent: 'はじめの説明への同意がまだなので、動いていません',
  off: '「有効」がオフなので、動いていません',
  exclude: 'このサイトは「使わないサイト」に入っているので、動いていません',
  unlisted: 'このサイトは「使うサイト」に入っていないので、動いていません（全ページへの適用がオフ）',
  private: '銀行・ログインらしい名前のサイトなので、自動では拾いません（「使うサイト」に足すと動きます）',
  login: 'パスワード欄が見えているので、止めています',
  edit: '編集できるページなので、止めています',
  stale: '拡張機能が更新されました。このタブを読み込み直すと動きます',
  none: 'このページでは動いていません（itoyomi が入れないページか、読み込みの途中です）',
};
// 状態の文（鍵 state_<状態>）。表は、ページが名乗ってよい状態の一覧も兼ねる（鍵を消さない）
globalThis.jevState = (k) => {
  const S = globalThis.JEV_STATE; if (!S[k]) k = 'none';
  const args = { off: ['p_enabled'], exclude: ['nameExclude'], unlisted: ['nameSites'], private: ['nameSites'] }[k] || [];
  return globalThis.jevT(`state_${k}`, ...args.map((x) => globalThis.jevT(x))) || S[k];
};
