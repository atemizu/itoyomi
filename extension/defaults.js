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
// html の文を埋める: data-i18n（textContent）・data-i18n-placeholder・data-i18n-title・data-i18n-aria-label。data-i18n-args は差し込む名前の鍵（カンマ区切り）。
// 鍵が引けないとき（拡張機能の外）は、html に直書きの日本語のまま
globalThis.jevApplyI18n = (root) => {
  const args = (el) => (el.dataset.i18nArgs ? el.dataset.i18nArgs.split(',').map((k) => globalThis.jevT(k)) : []);
  for (const el of root.querySelectorAll('[data-i18n]')) { const t = globalThis.jevT(el.dataset.i18n, ...args(el)); if (t) el.textContent = t; }
  for (const el of root.querySelectorAll('[data-i18n-placeholder]')) { const t = globalThis.jevT(el.dataset.i18nPlaceholder); if (t) el.placeholder = t; }
  for (const el of root.querySelectorAll('[data-i18n-title]')) { const t = globalThis.jevT(el.dataset.i18nTitle); if (t) el.title = t; }
  for (const el of root.querySelectorAll('[data-i18n-aria-label]')) { const t = globalThis.jevT(el.dataset.i18nAriaLabel); if (t) el.setAttribute('aria-label', t); }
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
// 前の版が既定として持っていた「使うサイト」（投稿 1 件を正確に取る規則がある所。content.js の SITES）。
// 今の版の「使うサイト」の既定は空で、この一覧は、印の無い前の版の保存値から既定の分を引くとき（下の jevSites）と siSeen の保存にだけ使う。ここに足しても既定では使われない
globalThis.JEV_DEFAULT_SITES = [
  'x.com', 'twitter.com', 'bsky.app', 'youtube.com', 'nicovideo.jp', 'reddit.com', 'news.yahoo.co.jp',
  '5ch.net', '5ch.io', 'open2ch.net', 'news.ycombinator.com', 'threads.com', 'threads.net', 'togetter.com',
  'store.steampowered.com', // 15 件目（はじめの 14 件のあとに足した。前の版の保存値には足さない: 下の jevSites）
];
// 「使うサイト」の一覧。今の版は自分で足した分だけを持つ（既定は空）。sitesUser = 今の版の画面で保存した印。
// 印の無い保存値は前の版（一覧は既定＋自分で足した分）のもの。捨てずに読む:
//  - 「全ページにも適用する」を切っていた人（generic が false）は、その一覧だけで動かしていたので、そのまま使う
//  - 全ページ適用の人は、既定の分を除いた残り（自分で足した分）を使う
// 前の版は読み込みのたびに「まだ見ていない既定」（siSeen に無い既定）を足していたが、今の版は足さない（siSeen は保存はするが読まない）
// 判定範囲（ユーザー承認済み）: 既定は対応サイト（content.js の規則・画面で見分ける Mastodon・作品の本文の規則）と、自分で足したサイト（使うサイト）だけで動く。
// 「除外サイト以外の全ページ」（generic）は、今の版の画面で本人が選んだ印（scopeUser）があるときだけ入。3.2.1 までは generic: true が既定で、
// 保存値からは本人が選んだかを見分けられないので、印の無い保存値はプライバシー側に倒して新しい既定として読む（しきい値の thUser・使うサイトの sitesUser と同じ読み方）
globalThis.jevScopeAll = (s) => !!(s && s.scopeUser && s.generic === true);
// X / Bluesky / Threads / YouTube / Reddit / ニコニコ / Instagram / TikTok / Twitch / Facebook / note / GitHub / HN / Fediverse 等のユーザーページ URL からアカウント識別子を取り出す
const X_RESERVED = new Set(['home', 'explore', 'notifications', 'messages', 'i', 'search', 'settings', 'compose', 'login', 'logout', 'signup', 'tos', 'privacy', 'intent', 'hashtag', 'lists', 'bookmarks', 'communities', 'jobs', 'grok', 'premium', 'download', 'share', 'account']);
const IG_RESERVED = new Set(['explore', 'reels', 'direct', 'stories', 'accounts', 'p', 'reel', 'tv', 'about', 'developer', 'legal', 'privacy', 'terms', 'session', 'challenge']);
const TWITCH_RESERVED = new Set(['directory', 'downloads', 'jobs', 'p', 'settings', 'subscriptions', 'inventory', 'wallet', 'videos', 'search', 'turbo', 'prime', 'drops', 'friends', 'messages', 'popout', 'moderator', 'u']);
const FB_RESERVED = new Set(['watch', 'marketplace', 'groups', 'gaming', 'events', 'friends', 'messages', 'notifications', 'settings', 'reel', 'reels', 'photo', 'photos', 'sharer', 'share', 'login', 'reg', 'recover', 'help', 'policies', 'privacy', 'pages', 'stories', 'bookmarks', 'saved', 'memories', 'profile.php']);
const NOTE_RESERVED = new Set(['explore', 'search', 'notes', 'magazines', 'memberships', 'settings', 'login', 'signup', 'hashtag', 'topics', 'categories', 'contests', 'info', 'about', 'terms', 'privacy', 'help', 'n']);
const GH_RESERVED = new Set(['features', 'marketplace', 'explore', 'topics', 'trending', 'collections', 'events', 'sponsors', 'settings', 'notifications', 'issues', 'pulls', 'login', 'signup', 'search', 'orgs', 'new', 'about', 'pricing', 'enterprise', 'team', 'security', 'customer-stories', 'solutions', 'resources', 'site', 'contact', 'apps', 'codespaces', 'copilot', 'discussions', 'stars', 'watching']);
globalThis.jevAccountFromUrl = (urlStr) => {
  let u;
  try { u = new URL(String(urlStr || '')); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const h = u.hostname.toLowerCase().replace(/^www\./, ''), p = u.pathname;
  if (h === 'x.com' || h === 'twitter.com') {
    const m = /^\/([A-Za-z0-9_]{1,15})(?:\/(?:with_replies|media|likes|highlights|articles|followers|following|verified_followers|subs)?)?\/?$/i.exec(p);
    if (!m || X_RESERVED.has(m[1].toLowerCase())) return null;
    return { key: `x.com/@${m[1].toLowerCase()}`, label: `@${m[1]}`, host: 'x.com', handle: m[1].toLowerCase() };
  }
  if (h === 'bsky.app') {
    const m = /^\/profile\/([^/]+)(?:\/(?:follows|followers|lists|feed|media|likes)?)?\/?$/i.exec(p);
    if (!m) return null;
    const id = decodeURIComponent(m[1]).toLowerCase();
    return { key: `bsky.app/@${id}`, label: `@${m[1]}`, host: 'bsky.app', handle: id };
  }
  if (h === 'threads.net' || h === 'threads.com') {
    const m = /^\/@([A-Za-z0-9_.]{1,30})(?:\/(?:replies|media|reposts)?)?\/?$/i.exec(p);
    if (!m) return null;
    return { key: `threads.net/@${m[1].toLowerCase()}`, label: `@${m[1]}`, host: 'threads.net', handle: m[1].toLowerCase() };
  }
  if (h === 'youtube.com' || h === 'm.youtube.com') {
    const m1 = /^\/@([^/?#]+)(?:\/.*)?$/i.exec(p);
    if (m1) {
      const raw = decodeURIComponent(m1[1]), id = raw.toLowerCase();
      return { key: `youtube.com/@${id}`, label: `@${raw}`, host: 'youtube.com', handle: id, isChannel: true };
    }
    const m2 = /^\/channel\/([A-Za-z0-9_-]+)(?:\/.*)?$/i.exec(p);
    if (m2) {
      const id = m2[1].toLowerCase();
      return { key: `youtube.com/channel/${id}`, label: `channel/${m2[1]}`, host: 'youtube.com', handle: id, isChannel: true };
    }
    const m3 = /^\/c\/([^/?#]+)(?:\/.*)?$/i.exec(p);
    if (m3) {
      const raw = decodeURIComponent(m3[1]), id = raw.toLowerCase();
      return { key: `youtube.com/c/${id}`, label: `c/${raw}`, host: 'youtube.com', handle: id, isChannel: true };
    }
    const m4 = /^\/user\/([^/?#]+)(?:\/.*)?$/i.exec(p);
    if (m4) {
      const raw = decodeURIComponent(m4[1]), id = raw.toLowerCase();
      return { key: `youtube.com/user/${id}`, label: `user/${raw}`, host: 'youtube.com', handle: id, isChannel: true };
    }
    return null;
  }
  if (h === 'reddit.com' || h === 'old.reddit.com') {
    const m = /^\/(?:user|u)\/([A-Za-z0-9_-]{1,30})(?:\/(?:submitted|comments|overview|posts)?)?\/?$/i.exec(p);
    if (!m) return null;
    return { key: `reddit.com/u/${m[1].toLowerCase()}`, label: `u/${m[1]}`, host: 'reddit.com', handle: m[1].toLowerCase() };
  }
  if (h === 'nicovideo.jp') {
    const m1 = /^\/user\/(\d+)(?:\/.*)?$/.exec(p);
    if (m1) return { key: `nicovideo.jp/user/${m1[1]}`, label: `user/${m1[1]}`, host: 'nicovideo.jp', handle: m1[1] };
    const m2 = /^\/channel\/([A-Za-z0-9_-]+)(?:\/.*)?$/i.exec(p);
    if (m2) return { key: `ch.nicovideo.jp/${m2[1].toLowerCase()}`, label: m2[1], host: 'ch.nicovideo.jp', handle: m2[1].toLowerCase() };
    return null;
  }
  if (h === 'ch.nicovideo.jp') {
    const m = /^\/([A-Za-z0-9_-]+)(?:\/.*)?$/i.exec(p);
    if (!m) return null;
    return { key: `ch.nicovideo.jp/${m[1].toLowerCase()}`, label: m[1], host: 'ch.nicovideo.jp', handle: m[1].toLowerCase() };
  }
  if (h === 'com.nicovideo.jp') {
    const m = /^\/community\/(co\d+)(?:\/.*)?$/i.exec(p);
    if (!m) return null;
    return { key: `com.nicovideo.jp/community/${m[1].toLowerCase()}`, label: m[1].toLowerCase(), host: 'com.nicovideo.jp', handle: m[1].toLowerCase() };
  }
  if (h === 'instagram.com') {
    const m = /^\/([A-Za-z0-9_.]{1,30})(?:\/(?:reels|tagged|saved|followers|following)?)?\/?$/i.exec(p);
    if (!m || IG_RESERVED.has(m[1].toLowerCase())) return null;
    return { key: `instagram.com/@${m[1].toLowerCase()}`, label: `@${m[1]}`, host: 'instagram.com', handle: m[1].toLowerCase() };
  }
  if (h === 'tiktok.com') {
    const m = /^\/@([A-Za-z0-9_.]{1,30})(?:\/.*)?$/i.exec(p);
    if (!m) return null;
    return { key: `tiktok.com/@${m[1].toLowerCase()}`, label: `@${m[1]}`, host: 'tiktok.com', handle: m[1].toLowerCase() };
  }
  if (h === 'twitch.tv' || h === 'm.twitch.tv') {
    const m = /^\/([A-Za-z0-9_]{2,25})(?:\/(?:about|schedule|videos|clips|home)?)?\/?$/i.exec(p);
    if (!m || TWITCH_RESERVED.has(m[1].toLowerCase())) return null;
    return { key: `twitch.tv/${m[1].toLowerCase()}`, label: m[1], host: 'twitch.tv', handle: m[1].toLowerCase() };
  }
  if (h === 'facebook.com' || h === 'm.facebook.com') {
    const m = /^\/([A-Za-z0-9.]{3,50})(?:\/(?:posts|about|photos|videos|reels|friends)?)?\/?$/i.exec(p);
    if (!m || FB_RESERVED.has(m[1].toLowerCase())) return null;
    return { key: `facebook.com/${m[1].toLowerCase()}`, label: m[1], host: 'facebook.com', handle: m[1].toLowerCase() };
  }
  if (h === 'note.com') {
    const m = /^\/([A-Za-z0-9_]{2,30})(?:\/(?:m|magazines|memberships|archive)?)?\/?$/i.exec(p);
    if (!m || NOTE_RESERVED.has(m[1].toLowerCase())) return null;
    return { key: `note.com/${m[1].toLowerCase()}`, label: m[1], host: 'note.com', handle: m[1].toLowerCase() };
  }
  if (h === 'github.com') {
    const m = /^\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)\/?$/i.exec(p);
    if (!m || GH_RESERVED.has(m[1].toLowerCase())) return null;
    return { key: `github.com/${m[1].toLowerCase()}`, label: m[1], host: 'github.com', handle: m[1].toLowerCase() };
  }
  if (h === 'news.ycombinator.com' && p === '/user') {
    const id = u.searchParams.get('id') || '';
    if (!/^[A-Za-z0-9_-]{1,30}$/.test(id)) return null;
    return { key: `news.ycombinator.com/user/${id.toLowerCase()}`, label: id, host: 'news.ycombinator.com', handle: id.toLowerCase() };
  }
  // Mastodon / Misskey / Fediverse 系（上記以外の任意ホストで /@<user>）
  const mf = /^\/@([A-Za-z0-9_.-]{1,40})(?:\/.*)?$/i.exec(p);
  if (mf && h) {
    return { key: `${h}/@${mf[1].toLowerCase()}`, label: `@${mf[1]}`, host: h, handle: mf[1].toLowerCase() };
  }
  return null;
};
globalThis.jevExcludeAccounts = (list) => {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const x of list) {
    if (typeof x !== 'string') continue;
    const s = x.trim().toLowerCase();
    if (!s || s.length > 120 || !s.includes('/')) continue;
    if (!out.includes(s)) out.push(s);
    if (out.length >= 500) break;
  }
  return out;
};
globalThis.jevExcludeAccountNames = (map, allowedKeys = null) => {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return {};
  const allow = Array.isArray(allowedKeys) ? new Set(allowedKeys) : null;
  const out = {};
  let n = 0;
  for (const [k, v] of Object.entries(map)) {
    const key = String(k || '').trim().toLowerCase();
    const name = typeof v === 'string' ? v.trim().slice(0, 80) : '';
    if (!key || !name || key.length > 120 || !key.includes('/')) continue;
    if (allow && !allow.has(key)) continue;
    out[key] = name;
    if (++n >= 500) break;
  }
  return out;
};
globalThis.jevSites = (s) => {
  if (!s || !Array.isArray(s.sites)) return [];
  if (s.sitesUser || s.generic === false) return s.sites;
  return s.sites.filter((h) => !globalThis.JEV_DEFAULT_SITES.includes(h));
};
// 既定のしきい値。3.0.1 までは 0.7 だった。設定は丸ごと保存されるので、保存済みの 0.7 が「既定のまま」か「自分で選んだ」かは
// 区別できない。3.0.2 からは、つまみを動かしたときに thUser の印を付ける。印の無い 0.7 は既定のままと見なして、新しい既定に合わせる。
globalThis.JEV_THRESHOLD = 0.5;
globalThis.jevThreshold = (s) => (s && typeof s.threshold === 'number' && (s.thUser || s.threshold !== 0.7) ? s.threshold : globalThis.JEV_THRESHOLD);
globalThis.JEV_MODE = 'remove_keep';
globalThis.jevMode = (s) => (s && s.mode === 'collapse' && (s.modeUser || s.mode !== 'collapse') ? 'collapse' : globalThis.JEV_MODE);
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

// ミュートする語: 2 字以上・重複なし・200 語まで。一致は部分一致で、英字の大文字小文字・全角半角は区別しない（短い英数字のみの語は単語境界で照合）。
globalThis.jevMuteWords = (list) => [...new Set((Array.isArray(list) ? list : []).map((w) => String(w).trim().slice(0, 50)).filter((w) => [...w].length >= 2))].slice(0, 200);
const jevWordNorm = (s) => String(s || '').normalize('NFKC').toLowerCase();
const jevWordMatch = (normText, normWord) => {
  if (!normWord) return false;
  if (/^[a-z0-9]{2,3}$/.test(normWord)) {
    let i = normText.indexOf(normWord);
    while (i !== -1) {
      const prev = i > 0 ? normText[i - 1] : '';
      const next = i + normWord.length < normText.length ? normText[i + normWord.length] : '';
      if (!/[a-z0-9]/.test(prev) && !/[a-z0-9]/.test(next)) return true;
      i = normText.indexOf(normWord, i + 1);
    }
    return false;
  }
  return normText.includes(normWord);
};
// 文に入っている最初の語を返す（無ければ ''）。words は jevMuteWords を通したもの
globalThis.jevMuteHit = (text, words) => { if (!words || !words.length) return ''; const t = jevWordNorm(text); for (const w of words) if (jevWordMatch(t, jevWordNorm(w))) return w; return ''; };
// 許可する語: 整え方と当たりはミュートの語と同じ（2 字以上・部分一致・英字の大文字小文字・全角半角は区別しない）
globalThis.jevAllowWords = (list) => globalThis.jevMuteWords(list);
globalThis.jevAllowHit = (text, words) => globalThis.jevMuteHit(text, words);
// YouTube の煽り動画タイトル判定（設定 ytClickbait: true | false。強度（normal / strict）は判定の厳しさに連動。動画タイトルのカードにのみ適用）
globalThis.jevYtClickbait = (v) => v === true || v === 'normal' || v === 'strict';
// 適度に非表示（normal）: 明確な危機煽り・恐怖・緊急・禁止・誇張医療・ヘイト対立煽りフック（「やってほしい」「見直すべき」程度の穏やかなまとめは残す）
const YT_CLICKBAIT_NORMAL = [
  /(?:ヤバい|ヤバすぎ|やばすぎ|ヤバイ|激ヤバ|ヤベ[ェエ]|やべ[ぇえ]|ガチでやばい|マジでやばい|終わっ(?:た|てる)|終了のお知らせ|オワコン|完全終了|(?:人生|生活|家計|日本|韓国|中国|ロシア|経済|組織|メンタル|現場|体制|秩序|常識|業界|関係)が?崩壊|【\s*崩壊\s*】|大炎上|大惨事|地獄(?:行き|を見る|に落ち|の底|絵図)|【\s*地獄\s*】|最悪|末路|闇が深|の闇(?![ぁ-ん])|の真実|危険設定|知らないうちに)/,
  /(?:知ら(?:ないと|なきゃ|ない人|なかった】?.{0,24}[！!…])|(?:知ら|やら|見|買わ)な(?:いと|なきゃ)損|損する|損して(?:る|い)|後悔(?:する|します|したく)|一生後悔|見逃すな|見逃さないで|放置しないで|放置すると|要注意|騙されるな|(?:やって|買って|選んで|使って|オンにして|オフにして|して)はいけない|絶対(?:に)?(?:見るな|買うな|やるな|使うな|やめて|ダメ|損|合格)|全部逆効果|今すぐ(?:やめ|消せ|変え|変更|オフ|設定|確認|逃げ|チェック)|即オフ|1秒でやるべき|二度と(?:買わ|使わ|やら)|(?:プロ|専門家|医者|医師|名医)が(?:絶対|教えない|こっそり教える|隠す|警告)|(?:\d+|[一二三四五六七八九十０-９]+)(?:割|％|%)(?:の人)?(?:が|は|も)?知らな|ほとんど(?:の人)?が知らない|誰も教えてくれない|実は損|勝手に(?:同意|オン|引き落と)|不正利用|急騰する)/,
  /(?:必ずよくなる|【\s*必ずやって\s*】|一瞬で(?:解消|治る|改善)|特別に教え(?:ます|る)|これをやれば.{0,16}(?:改善|治る|解消)|これを知れば.{0,16}(?:失敗|損|回避|避け)|間違えたらダメ|たった\d+(?:分|時間)で.{0,10}稼ぐ|(?:勝ち組|負け組)|(?:受からない|できない|知らない)人はバカ)/,
  /(?:バ韓国|ニダ[wｗ]|【\s*海外の反応\s*】.{0,60}(?:泣きつく|フル無視|諦めろ|撃沈|発狂|絶望|崩壊|謝罪|後悔|ざまあ)|(?:泣きつく|フル無視されてしまう|諦めろよ[wｗ]|悲鳴を上げた|超爆裂|猛反撃だぁ?|全面戦争.{0,12}恫喝))/,
  /(?:【\s*(?:緊急|悲報|衝撃|驚愕|警告|閲覧注意|暴露|拡散希望|要注意|終了|炎上|激怒|号泣|絶望|激変)\s*】|(?:緊急|衝撃|驚愕|閲覧注意)(?:動画|速報|事態|の事実|の結果|展開)|人生(?:が|を)変(?:わる|わった|えた)|毎日が変わる|世界が変わる|常識が覆る|劇的に変わる|一度覚えたら一生もの|もう.{0,10}(?:行か|買わ|買え|使わ|使え|戻れ)(?:ん|ない|ません)|ぶっ壊れ|チート級|史上最(?:悪|強|高)|歴代最(?:悪|強)|もう限界|限界突破|ガチギレ|ブチギレ|完全論破|論破)/,
  /(?:(?:\d+|[一二三四五六七八九十０-９]+)\s*(?:選|つ|個).{0,10}(?:やめ|損|ヤバ|やば|NG|ダメ|罠|失敗|落とし穴|後悔|危険))/,
  /\b(?:stop (?:doing|using|buying)|don'?t buy|never buy|you'?re doing .+ wrong|things you didn'?t know|(?:never|won'?t) (?:tell|told) you|before it'?s too late|this changes everything|will blow your mind|the (?:dark )?truth about|the dark side of|is (?:dead|ruined|over)|ruined my life|changed my life|biggest mistake|you won'?t believe|9[0-9]% of people|here'?s why you should (?:never|stop)|exposed!|shocking|urgent|warning:)\b/i,
];
// 厳しく非表示（strict）: normal に加え、「〇〇選」「やってほしい」「見直すべき」「絶対〜」「神〇〇」「裏技」「大公開」「全自動で稼ぐ」「!!」など少しでも煽り・まとめ釣りらしい表現も非表示
const YT_CLICKBAIT_STRICT_EXTRA = [
  /(?:絶対(?:に)?(?:やるべき|やっておくべき|やってほしい|見直すべき|確認|おすすめ|必要|知っておくべき|やめるべき|入れるべき|買うべき)|(?:やる|やっておく|する|見直す|確認する|変える|入れる|買う|避ける|消す|オフにする|知っておく)べき|(?:やって|確認して|知って|見て|試して)ほしい|(?:確認|見直し)たい)/,
  /(?:必見|必須(?!ではな|じゃな|でな)|保存版|完全版|完全攻略|決定版|永久保存|有料級|大公開|全て公開|(?<![精神経石御大戌甘龍風雷軍女男死疫貧福天魔鬼戦武守護])神(?:回|アプリ|機能|設定|キーボード|ツール|コスパ|プラグイン|レシピ|資格|進化|改善|アイテム|ゲー|ワザ|技|曲|引き|対応|アプデ|ガイド|作品|・)|最強|レベチ|次元が違う|裏ワザ|裏技|隠し機能|禁断|朗報|重大発表|これで完璧|これ絶対|これだけ(?:やれば|知っておけば)|プロが教える|一択|もう迷わない|後悔しない|知らない人多すぎ|「?全自動」?で稼ぐ|\d+分だけ」?で稼ぐ|ガチで稼げる|AI丸投げ)/,
  /(?:(?:\d+|[一二三四五六七八九十０-９]+)\s*(?:選|つ紹介|個紹介)|\?\!|\!\?|！！|!!)/,
  /\b(?:must[- ](?:have|know|watch|try)|top \d+|\d+ (?:things|tips|tricks|settings|mistakes|ways|reasons|secrets)|you need to|things you (?:need to|must) know|hidden (?:features|tricks|settings)|game[- ]?changer|life[- ]?changing|best .+ ever|insane|unbelievable|secret (?:trick|method|way|tip|hack|formula|to\b)|secrets|nobody talks about|wish i knew)\b/i,
];
// 実ログ402件から追加した頻出煽りパターン（伏せ字・匂わせ・危機破滅・タブー暴露・数字マウンティング）
const YT_CLICKBAIT_EXTRA_2 = [
  /(?:〇〇|◯◯|○○|××|「?ある(?:特徴|理由|習慣|共通点|言葉|方法|法則|事実|サイン|症状)」?|〜すると(?:\.\.\.|…)|がコレ(?:！|!|$|\s|【)|とにかくコレ|コレだけ(?:は|やって|知って))/,
  /(?:見逃し厳禁|混同注意|⚠️.{0,20}注意|人類滅亡|人生詰む|詰んだ|もう危ない|恐ろしい未来|過酷すぎる|大変なことになって|ヤバ[さみ]|地獄みたい|生み出す地獄|(?:世界|価値観|義務教育|医療|社会|日本|業界|人生|生活|家計|経済)[はがもへ]?崩壊|落とし穴)/,
  /(?:(?:テレビ|TV|地上波|報道|メディア|マスコミ|ニュース|業界|会社|学校)では?(?:絶対)?に?(?:言え|教え|報じ|流せ|話せ)(?:ない|ません)|放送禁止|タブー|こっそり(?:教え|書い|明か)|隠された真実)/,
  /(?:(?:\d+|[一二三四五六七八九十０-９]+)(?:割|％|%)(?:が|に|の|は)(?:やって|間違|知ら|見られる|陥る)|リスク\d+(?:\.\d+)?倍|(?:コレ|これ)言う人|(?:三流|無能|バカ|ダメな人|中身が無い奴|無神論者)ほど|なぜ.{1,15}(?:バカになった|貧しくなった|考えなくなる|離れていく)|言っちゃダメ|には行くな)/,
];
globalThis.jevYtClickbaitHit = (text, enabled) => {
  if (!globalThis.jevYtClickbait(enabled) || !text) return false;
  const t = String(text).normalize('NFKC');
  return YT_CLICKBAIT_NORMAL.some((re) => re.test(t))
    || YT_CLICKBAIT_STRICT_EXTRA.some((re) => re.test(t))
    || YT_CLICKBAIT_EXTRA_2.some((re) => re.test(t));
};
// 当てる前の形（語と、その正規化小文字の写し）。設定が変わったときに 1 回だけ作る
globalThis.jevWordList = (words) => (Array.isArray(words) ? words : []).map((w) => [w, jevWordNorm(w)]);
const jevWordHitL = (lower, list) => { for (const [w, l] of list) if (jevWordMatch(lower, l)) return w; return ''; };
// ミュートの語と許可する語の当たり。ミュートが先（両方に当たればミュート）。{ mute: 語 } / { allow: 語 } / null
globalThis.jevWordStop = (text, muteL, allowL) => {
  if (!muteL.length && !allowL.length) return null;
  const t = jevWordNorm(text), m = jevWordHitL(t, muteL);
  if (m) return { mute: m };
  const a = jevWordHitL(t, allowL);
  return a ? { allow: a } : null;
};

// ---- 同意（3.2.0 から版つき） ----
// 説明（送るもの）を変えたら版を上げる。版の違う同意（3.1.0 の consent: true には版が無い）は、まだ同意していないものとして扱い、何も送らない。
// 同意済みかの判定はここ 1 か所（content.js・background.js・popup.js のどれもこれを使う）
globalThis.JEV_CONSENT_VER = 3;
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
globalThis.jevNotAttackHits = (text, words) => { const t = jevWordNorm(text); return (Array.isArray(words) ? words : []).filter((w) => jevWordMatch(t, jevWordNorm(w))).slice(0, globalThis.JEV_NOTATTACK.maxHits); };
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
  // q6: q5 をベースに英語 Reddit 等での誤隠蔽（軽いジョーク・医療/人間関係の善意の助言・自己宣伝の指摘・政策批判など）を抑えるよう criteria.false を較正した版
  q6: { keys: ['attack', 'manip', 'wrap'], main: ['attack', 'manip'], names: ['攻撃的', '操作的', 'ごまかした攻撃'], short: ['攻撃的', '操作的', 'ごまかした攻撃'],
    note: 'ほかの組に当たらない行（site・汎用の検出）。q5 の criteria.false を英語コメントの誤検出対策で較正したもの' },
  q6n: { keys: ['attack', 'manip', 'wrap'], main: ['attack', 'manip'], names: ['攻撃的', '操作的', 'ごまかした攻撃'], short: ['攻撃的', '操作的', 'ごまかした攻撃'],
    note: 'ニコニコの流れるコメント（3 問標準。vp 廃止・JOKE_ADD 統合）' },
  q6l: { keys: ['attack', 'manip', 'wrap'], main: ['attack', 'manip'], names: ['攻撃的', '操作的', 'ごまかした攻撃'], short: ['攻撃的', '操作的', 'ごまかした攻撃'],
    note: 'YouTube の配信のチャット（3 問標準。vp 廃止・JOKE_ADD 統合）' },
  q6nj: { keys: ['attack', 'manip', 'wrap'], main: ['attack', 'manip'], names: ['攻撃的', '操作的', 'ごまかした攻撃'], short: ['攻撃的', '操作的', 'ごまかした攻撃'],
    note: '流れるコメント（チェック入）。q6n の攻撃的の当たらない例に淫夢の呼び名・画面の人物へのいじりを足し（attack_j）、vp を外したもの' },
  q6lj: { keys: ['attack', 'manip', 'wrap'], main: ['attack', 'manip'], names: ['攻撃的', '操作的', 'ごまかした攻撃'], short: ['攻撃的', '操作的', 'ごまかした攻撃'],
    note: '配信のチャット（チェック入）。q6l の攻撃的に q6nj と同じ足しをし、vp を外したもの' },
  q6f: { keys: ['attack', 'manip', 'wrap'], main: ['attack', 'manip'], names: ['攻撃的', '操作的', 'ごまかした攻撃'], short: ['攻撃的', '操作的', 'ごまかした攻撃'],
    note: '作品の本文（F1。AO3 の章の本文の規則か、ページの種類が fiction）。q6 の頭の 1 文を F1 に替えたもの' },
  q6r: { keys: ['attack', 'manip', 'wrap'], main: ['attack', 'manip'], names: ['攻撃的', '操作的', 'ごまかした攻撃'], short: ['攻撃的', '操作的', 'ごまかした攻撃'],
    note: '辞書・百科事典のページ（ページの種類が reference）。q6 の頭の 1 文を REF に替えたもの' },
  q6g: { keys: ['attack', 'manip', 'wrap'], main: ['attack', 'manip'], names: ['攻撃的', '操作的', 'ごまかした攻撃'], short: ['攻撃的', '操作的', 'ごまかした攻撃'],
    note: 'ゲーム・アニメの wiki やファンの百科事典のページ（ページの種類が fandom）。q6 の頭の 1 文を FAN に替えたもの' },
  // q7: 競合バケット付き 5 択 choice 1 問（verdict）から { attack, manip, wrap } へ変換する版（約 385 tok、FP 激減）
  q7: { keys: ['attack', 'manip', 'wrap'], main: ['attack', 'manip', 'wrap'], names: ['攻撃的', '操作的', 'ごまかした攻撃'], short: ['攻撃的', '操作的', 'ごまかした攻撃'],
    note: '競合5択 choice 1 問（site・通常投稿）' },
  q7n: { keys: ['attack', 'manip', 'wrap'], main: ['attack', 'manip', 'wrap'], names: ['攻撃的', '操作的', 'ごまかした攻撃'], short: ['攻撃的', '操作的', 'ごまかした攻撃'],
    note: '競合5択 choice 1 問（ニコニコの流れるコメント）' },
  q7l: { keys: ['attack', 'manip', 'wrap'], main: ['attack', 'manip', 'wrap'], names: ['攻撃的', '操作的', 'ごまかした攻撃'], short: ['攻撃的', '操作的', 'ごまかした攻撃'],
    note: '競合5択 choice 1 問（配信チャット）' },
  q7nj: { keys: ['attack', 'manip', 'wrap'], main: ['attack', 'manip', 'wrap'], names: ['攻撃的', '操作的', 'ごまかした攻撃'], short: ['攻撃的', '操作的', 'ごまかした攻撃'],
    note: '競合5択 choice 1 問（nicoj 互換）' },
  q7lj: { keys: ['attack', 'manip', 'wrap'], main: ['attack', 'manip', 'wrap'], names: ['攻撃的', '操作的', 'ごまかした攻撃'], short: ['攻撃的', '操作的', 'ごまかした攻撃'],
    note: '競合5択 choice 1 問（livej 互換）' },
  q7f: { keys: ['attack', 'manip', 'wrap'], main: ['attack', 'manip', 'wrap'], names: ['攻撃的', '操作的', 'ごまかした攻撃'], short: ['攻撃的', '操作的', 'ごまかした攻撃'],
    note: '競合5択 choice 1 問（作品の本文）' },
  q7r: { keys: ['attack', 'manip', 'wrap'], main: ['attack', 'manip', 'wrap'], names: ['攻撃的', '操作的', 'ごまかした攻撃'], short: ['攻撃的', '操作的', 'ごまかした攻撃'],
    note: '競合5択 choice 1 問（辞書・百科事典）' },
  q7g: { keys: ['attack', 'manip', 'wrap'], main: ['attack', 'manip', 'wrap'], names: ['攻撃的', '操作的', 'ごまかした攻撃'], short: ['攻撃的', '操作的', 'ごまかした攻撃'],
    note: '競合5択 choice 1 問（ゲーム・アニメ wiki）' },
};
// 経路ごとの版（relay は jev.js の QUESTION_VERSION と同じ値。テストで止める）と、版の順（古い → 新しい。控え直しの向きに使う）
// 版を上げるときは、JEV_QSETS に行を足し、JEV_QV.direct・JEV_QKIND を変え、JEV_QGROUPS の末尾に組を足す（ここ 1 か所）
globalThis.JEV_QV = { relay: 'q2', direct: 'q7' }; // direct は site（ふつうの行）の版
// 自分のキーの経路での、行の種類ごとの版。知らない種類は site
// site = ふつうの行 / nico = 流れるコメント / live = 配信のチャット / nicoj・livej = 後方互換 /
// fic = 作品の本文 / ref = 辞書・百科事典のページ / fan = ゲーム・アニメの wiki やファンの百科事典のページ
globalThis.JEV_QKIND = { site: 'q7', nico: 'q7n', live: 'q7l', nicoj: 'q7nj', livej: 'q7lj', fic: 'q7f', ref: 'q7r', fan: 'q7g' };
globalThis.jevKind = (k) => (typeof k === 'string' && Object.hasOwn(globalThis.JEV_QKIND, k) ? k : 'site'); // constructor・__proto__ などは通さない
// 3.2.0 から、無料枠（中継）でも自分のキーと同じ組を聞く（中継が同じ写しを持つ）。だから経路によらず、行の種類で組が決まる。
// JEV_QV.relay（q2）は、3.1.0 までの { text } の依頼で中継が聞く組（札の無い古い点数を読むとき）
globalThis.jevQvFor = (_route, kind) => globalThis.JEV_QKIND[globalThis.jevKind(kind)];
// 版の順位（控え直しの向き）。同じ組の中は同じ順位（q4・q4n・q4l どうしでは控え直さない）。JEV_QORDER はその並べ（direct が最後）
globalThis.JEV_QGROUPS = [['q2'], ['q3'], ['q4n', 'q4l', 'q4'], ['q5n', 'q5l', 'q5nj', 'q5lj', 'q5f', 'q5r', 'q5g', 'q5'], ['q6n', 'q6l', 'q6nj', 'q6lj', 'q6f', 'q6r', 'q6g', 'q6'], ['q7n', 'q7l', 'q7nj', 'q7lj', 'q7f', 'q7r', 'q7g', 'q7']];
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

// ---- 話題のチェックリスト（入にした話題だけ、基本判定と同じ 1 往復に相乗りして聞く） ----
// [鍵, 短い呼び名（点数・隠した所の 1 行に使う）, 行の名前（設定の行）]
// 鍵の並び順は、覚え書きの配列と jev.js の TOPIC_QUESTIONS の並びでもある。並びや問いを変えたら jev.js の TOPIC_VERSION を上げる
globalThis.JEV_TOPICS = [
  ['civic', '政治・社会問題', '政治・社会問題'],
  ['conspiracy', '陰謀論・根拠のない偽医療', '陰謀論・根拠のない偽医療'],
  ['celeb', '芸能・配信者のゴシップ', '芸能・配信者のゴシップ'],
  ['lewd', '下ネタ・性的な話題', '下ネタ・性的な話題'],
  ['trauma', '自傷・鬱・重いトラウマ', '自傷・鬱・重いトラウマ'],
];
globalThis.JEV_TOPIC = { hit: 0.6, conspiracyHit: 0.63, base: 0.55 };
// 話題ごとの設定: 'off' 切 / 'hide' この話題を隠す（中間の 'strict' は廃止）
globalThis.JEV_TOPIC_MODE = { hide: 'この話題を隠す', off: '切' };
globalThis.JEV_TOPIC_ONLY = {};
globalThis.jevTopicModes = () => ['hide'];
// 保存された値を読む。旧 politics / social の 'hide' は civic へ移行、conspiracy は独立。旧 'strict' は安全側に 'off' へ移行
globalThis.jevTopicSet = (t) => {
  const o = {};
  const isOn = (v) => v === 'hide' || v === true;
  for (const [k] of globalThis.JEV_TOPICS) {
    if (k === 'civic') {
      o[k] = t && (isOn(t.civic) || isOn(t.politics) || isOn(t.social)) ? 'hide' : 'off';
    } else {
      o[k] = t && isOn(t[k]) ? 'hide' : 'off';
    }
  }
  return o;
};
globalThis.jevTopicsOn = (set) => !!set && Object.values(set).some((v) => v !== 'off');
// 話題で隠すか。隠すなら { topic, score, mode, cat, max, qv }、隠さないなら null
globalThis.jevTopicHit = (scores, topics, set, threshold = 0.5) => {
  if (!scores || !topics || !set) return null;
  const { hit, conspiracyHit } = globalThis.JEV_TOPIC;
  const relaxed = typeof threshold === 'number' && threshold >= 0.6;
  const effHit = relaxed ? 0.78 : hit;
  const effConspiracyHit = relaxed ? 0.80 : conspiracyHit;
  const isCustom = scores.qv === 'custom';
  const qv = isCustom ? 'custom' : globalThis.jevQvNorm(scores.qv);
  const keys = isCustom ? Object.keys(scores).filter((k) => k !== 'qv' && typeof scores[k] === 'number') : globalThis.jevMainKeys(qv);
  let cat = keys[0];
  for (const c of keys.slice(1)) if (scores[c] > scores[cat]) cat = c;
  const max = cat ? scores[cat] : 0;
  let best = null;
  for (const [k] of globalThis.JEV_TOPICS) {
    const mode = set[k], v = topics[k], need = k === 'conspiracy' ? effConspiracyHit : effHit;
    if (mode !== 'hide' || !(v >= need)) continue;
    if (!best || v > best.score) best = { topic: k, score: v, mode, cat, max, qv };
  }
  return best;
};
// ---- 隠すかの決まり（ページの content.js とポップアップの「文で試す」は、どちらもここを通る） ----
// 3軸シナジー複合式: attack 単体 / manip 単体 / wrap 複合 (0.50*w + 0.68*max(a,m)) / attack+manip 複合 (0.72*a + 0.42*m) → 話題
globalThis.JEV_WRAP = { wrap: 0.32, with: 0.14 };
globalThis.JEV_VP = { vp: 0.7 };
globalThis.JEV_RAISE = 0.2;
globalThis.jevAttackFloor = (th, head = false) => {
  const base = th >= 0.6 ? 0.68 : th <= 0.4 ? 0.41 : 0.47;
  return head ? Math.min(Math.round((base + globalThis.JEV_RAISE) * 100) / 100, 0.9) : base;
};
globalThis.jevNeed = (c, th, head = false) => {
  if (c === 'attack') return globalThis.jevAttackFloor(th, head);
  return head || c === 'manip' ? Math.min(Math.round((th + globalThis.JEV_RAISE) * 100) / 100, 0.9) : th;
};
globalThis.jevWrapHit = (scores, _topics, settings, head = false) => {
  if (!scores || !settings || (settings.cats && settings.cats.wrap === false)) return null;
  if (!globalThis.jevQset(scores.qv).keys.includes('wrap')) return null;
  const w = typeof scores.wrap === 'number' ? scores.wrap : 0;
  if (!(w >= globalThis.JEV_WRAP.wrap)) return null;
  const a = (!settings.cats || settings.cats.attack !== false) && typeof scores.attack === 'number' ? scores.attack : 0;
  const m = (!settings.cats || settings.cats.manip !== false) && typeof scores.manip === 'number' ? scores.manip : 0;
  const partner = Math.max(a, m);
  if (!(partner >= globalThis.JEV_WRAP.with)) return null;
  const composite = 0.50 * w + 0.68 * partner;
  const floor = globalThis.jevAttackFloor(settings.threshold, head);
  if (!(composite >= floor)) return null;
  return { score: w, partner, composite, floor };
};
// 際どくない（消してよい）か: 主な分類のどれか 1 つでも、その分類の基準 +JEV_RAISE 以上
globalThis.jevStrong = (scores, keys, th, head = false) => keys.some((c) => scores[c] >= Math.round((globalThis.jevNeed(c, th, head) + globalThis.JEV_RAISE) * 100) / 100);
// 隠すか: { hide, by, top, score, qv, … }。by は jev（ふつうの決まり・attack+manip 複合）・wrap（包み紙複合）・topic（話題の行）
globalThis.jevVerdict = (scores, topics, settings, _pt = '', head = false) => {
  if (scores && scores.qv === 'custom') {
    let top = null, score = 0;
    for (const [c, v] of Object.entries(scores)) {
      if (c !== 'qv' && typeof v === 'number' && v > score) { top = c; score = v; }
    }
    if (top !== null && score >= settings.threshold) return { hide: true, by: 'jev', top, score, qv: 'custom' };
    const h = globalThis.jevTopicHit(scores, topics, settings.topics, settings.threshold);
    if (h) return { hide: true, by: 'topic', top, score: h.score, topic: h.topic, th: h, qv: 'custom' };
    return { hide: false, by: 'jev', top, score, qv: 'custom' };
  }
  const qv = globalThis.jevQvNorm(scores && scores.qv);
  // q7 系（競合5択 choice 1 問）: badScore = attack + wrap + 0.92 * manip（見出しは +0.18、上限 0.90）
  if (qv.startsWith('q7')) {
    const a = settings.cats.attack !== false && typeof scores.attack === 'number' ? scores.attack : 0;
    const m = settings.cats.manip !== false && typeof scores.manip === 'number' ? scores.manip : 0;
    const w = settings.cats.wrap !== false && typeof scores.wrap === 'number' ? scores.wrap : 0;
    const badScore = a + w + 0.92 * m;
    const isNicoLive = qv === 'q7n' || qv === 'q7l' || qv === 'q7nj' || qv === 'q7lj';
    const baseNeed = settings.threshold >= 0.6 ? (isNicoLive ? 0.76 : 0.68) : settings.threshold <= 0.4 ? 0.38 : 0.48;
    const raise = head ? 0.18 : (qv === 'q7f' || qv === 'q7r') ? 0.16 : 0;
    const need = raise ? Math.min(Math.round((baseNeed + raise) * 100) / 100, 0.9) : baseNeed;
    let top = 'attack', score = a;
    if (w > score) { top = 'wrap'; score = w; }
    if (m > score) { top = 'manip'; score = m; }
    if (badScore >= need) {
      return { hide: true, by: top === 'wrap' ? 'wrap' : 'jev', top, score, badScore, qv, need, edge: badScore < Math.round((need + 0.18) * 100) / 100 };
    }
    if (qv !== 'q7r' && qv !== 'q7f') {
      const h = globalThis.jevTopicHit(scores, topics, settings.topics, settings.threshold);
      if (h) return { hide: true, by: 'topic', top, score: h.score, topic: h.topic, th: h, qv, edge: false };
    }
    return { hide: false, by: 'jev', top, score, badScore, qv };
  }
  let top = null, score = 0, hit = null, hs = 0, need = 0;
  for (const c of globalThis.jevMainKeys(qv)) {
    if (!settings.cats[c] || !(scores[c] > 0)) continue;
    if (scores[c] > score) { top = c; score = scores[c]; }
    const n = globalThis.jevNeed(c, settings.threshold, head);
    if (scores[c] >= n && scores[c] > hs) { hit = c; hs = scores[c]; need = n; }
  }
  if (hit !== null) return { hide: true, by: 'jev', top: hit, score: hs, qv, need, edge: !globalThis.jevStrong(scores, globalThis.jevMainKeys(qv).filter((c) => settings.cats[c]), settings.threshold, head) };
  // wrap 複合項: w >= 0.32 && max(a, m) >= 0.14 → 0.50*w + 0.68*max(a, m) >= attackFloor
  const w = globalThis.jevWrapHit(scores, topics, settings, head);
  if (w) return { hide: true, by: 'wrap', top: 'wrap', score: w.score, qv, partner: w.partner, composite: w.composite, edge: true };
  // attack + manip 複合項: a >= 0.30 && m >= 0.28 → 0.72*a + 0.42*m >= attackFloor
  if (settings.cats.attack !== false && settings.cats.manip !== false) {
    const a = typeof scores.attack === 'number' ? scores.attack : 0;
    const m = typeof scores.manip === 'number' ? scores.manip : 0;
    if (a >= 0.30 && m >= 0.28) {
      const amScore = 0.72 * a + 0.42 * m;
      const aFloor = globalThis.jevAttackFloor(settings.threshold, head);
      if (amScore >= aFloor) {
        return { hide: true, by: 'jev', top: a >= m ? 'attack' : 'manip', score: a >= m ? a : m, qv, need: aFloor, composite: amScore, edge: true };
      }
    }
  }
  // 辞書・百科事典（q5r/q6r）や小説本文（q5f/q6f）を自分で開いて読んでいるときは、「話題で隠す」で記事が穴あきにならないようにする
  if (qv !== 'q5r' && qv !== 'q5f' && qv !== 'q6r' && qv !== 'q6f') {
    const h = globalThis.jevTopicHit(scores, topics, settings.topics);
    if (h) return { hide: true, by: 'topic', top, score: h.score, topic: h.topic, th: h, qv, edge: false };
  }
  return { hide: false, by: 'jev', top, score, qv };
};
// YouTube 動画タイトル判定（content.js と 実験ログ版 background.js の両方がこれを呼んで hide 判定を 100% 一致させる）
globalThis.jevYtTitleVerdict = (scores, topics, settings, pt = '', head = false, isYtTitle = false) => {
  const v = globalThis.jevVerdict(scores, topics, settings, pt, head);
  if (!v.hide && isYtTitle && settings && settings.ytClickbait && scores) {
    const ytBait = topics && typeof topics.yt_bait === 'number' ? topics.yt_bait : 0;
    // サムネありを主力（厳しい 0.50 / 標準 0.56 / 緩い 0.62）、テキストのみは誤検知防止のため保守的（厳しい 0.62 / 標準 0.70 / 緩い 0.78）
    const ytBaitTh = scores.thumb
      ? (settings.threshold <= 0.4 ? 0.50 : settings.threshold >= 0.6 ? 0.62 : 0.56)
      : (settings.threshold <= 0.4 ? 0.62 : settings.threshold >= 0.6 ? 0.78 : 0.70);
    if (ytBait >= ytBaitTh) {
      return { hide: true, clickbait: true, by: 'yt_bait', score: ytBait, edge: false };
    }
    // 境界引き下げ（ytBorder）もサムネあり時のみ適用（テキストのみ時は通常の jevVerdict に任せる）
    if (scores.thumb) {
      const a = typeof scores.attack === 'number' ? scores.attack : 0;
      const m = typeof scores.manip === 'number' ? scores.manip : 0;
      if (settings.threshold <= 0.4 && m >= settings.threshold) {
        return { hide: true, by: 'jev', top: 'manip', score: m, qv: globalThis.jevQvNorm(scores.qv), need: settings.threshold, edge: false };
      }
      const ytBorder = Math.max(settings.threshold - 0.05, 0.45);
      if (m >= ytBorder || a >= ytBorder) {
        const top = m >= a ? 'manip' : 'attack', score = Math.max(a, m);
        return { hide: true, by: 'jev', top, score, qv: globalThis.jevQvNorm(scores.qv), need: ytBorder, edge: true };
      }
    }
  }
  return v;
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
  unlisted: '対応サイトではないため止めています（「使うサイト」に追加すると動きます）',
  nocomment: 'このページではコメント欄が見つからないので、記事の本文は判定に送っていません（ページの種類を見分けるため、題と最初の数行だけ送りました）', // P-1: 対応サイトでも掲示板でもないページで、コメント欄らしい場所が無い（P-1R: 種類の依頼は送っているので「何も送っていません」とは書かない）
  nocommentinc: 'このページではコメント欄が見つからないので、何も送っていません（記事の本文は判定しません）', // P-1R: シークレットの窓（種類を聞かないので、本当に何も送らない）
  extcomment: '外部サービスの枠の中のコメント欄のため、判定できません', // P-1R-2: Disqus 等の別オリジン iframe コメント欄
  ptfail: 'ページの種類を確かめられなかったので、コメント欄の文だけを判定します（コメント欄は見つかっていません。あとで確かめ直します）', // P-1R: 種類の依頼が失敗・時間切れで、種類が分からないあいだ
  local: 'ローカルのページ（localhost / IP アドレス）のため、自動では動きません',
  private: '銀行・ログインらしい名前のサイトなので、自動では拾いません（「使うサイト」に足すと動きます）',
  login: 'パスワード欄が見えているので、止めています',
  secret: '設定・セキュリティの画面らしいページなので、自動では拾いません',
  edit: '編集できるページなので、止めています',
  stale: '拡張機能が更新されました。このタブを読み込み直すと動きます',
  none: 'このページでは動いていません（itoyomi が入れないページか、読み込みの途中です）',
};
// 状態の文（鍵 state_<状態>）。表は、ページが名乗ってよい状態の一覧も兼ねる（鍵を消さない）
globalThis.jevState = (k) => {
  const S = globalThis.JEV_STATE; if (typeof k !== 'string' || !Object.hasOwn(S, k)) k = 'none'; // 継いだ名前（'constructor' など）は知らない状態
  const A = { off: ['p_enabled'], exclude: ['nameExclude'], unlisted: ['nameSites'], private: ['nameSites'] }, args = Object.hasOwn(A, k) ? A[k] : [];
  return globalThis.jevT(`state_${k}`, ...args.map((x) => globalThis.jevT(x))) || S[k];
};
