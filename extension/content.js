// 文のかたまりを見つけて背景へ送り、返ってきた点数で隠す。
// - 対応サイトは SITES の規則で「投稿 1 件」を正確に取る。それ以外のページは generic.js の汎用検出。
// - 送るのは、画面の近くにしばらく留まったものだけ。1 ページあたりの送る速さにも上限がある（費用の歯止め）。
// - ページの DOM にノードは足さない。要素に data-jevh 属性を付けるだけ（見た目は content.css）。
(() => {
  const G = jevGeneric;
  const isTop = window.top === window;
  let sameOriginAsTop = isTop;
  if (!isTop) { try { sameOriginAsTop = !!window.top.location.href; } catch { sameOriginAsTop = false; } }

  // about:blank / srcdoc の枠は自分のホスト名が空。親のホストとして扱う（除外や安全側の網をすり抜けさせない）。
  let host = location.hostname;
  if (!host) { try { host = window.parent.location.hostname || window.top.location.hostname; } catch { host = ''; } }
  host = host.replace(/\.$/, '');
  if (!host) return;
  let topHost = host;
  if (!isTop) {
    try {
      topHost = sameOriginAsTop ? window.top.location.hostname
        : new URL(location.ancestorOrigins[location.ancestorOrigins.length - 1]).hostname;
    } catch { topHost = host; }
  }

  const norm = (s) => (s || '').replace(/[\u200B-\u200D\u2060\uFEFF]/g, '').replace(/[^\S\n]+/g, ' ').replace(/ ?\n[ \n]*/g, '\n').trim();
  // 要素の文字を、段落や改行の切れ目を保って取る（textContent だと段落がくっつき、innerText は隠した後に変わる）
  const BREAK = new Set(['p', 'div', 'li', 'blockquote', 'pre', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'tr', 'dd', 'dt', 'section']);
  function textOf(el) {
    let out = '';
    (function walk(n) {
      for (let c = n.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) {
          // 改行をそのまま見せている要素（white-space: pre-wrap など）の改行は残す
          const pre = c.data.includes('\n') && n.nodeType === 1 && /^pre/.test(getComputedStyle(n).whiteSpace);
          out += pre ? c.data.replace(/[^\S\n]+/g, ' ') : c.data.replace(/\s+/g, ' ');
        }
        else if (c.nodeType === 1) {
          const ln = c.localName;
          if (ln === 'br') { out += '\n'; continue; }
          if (ln === 'script' || ln === 'style' || ln === 'template') continue;
          const b = BREAK.has(ln);
          if (b) out += '\n';
          walk(c);
          if (b) out += '\n';
        }
      }
    })(el);
    return norm(out);
  }

  // 規則: post = 投稿 1 件の要素 / text = その中の本文（複数なら改行でつなぐ） / textFn = 本文を取る関数
  //       self = 本文の指定に当たらなければ要素自身の文字 / compact = 行の一覧用の小さいラベル（チャット。急がない扱いで送る）
  //       fixedRow = 1 行の高さが決まっている一覧（消さずにたたむ）
  const threadsText = (el) => [...el.querySelectorAll('span[dir="auto"]:not([translate]):not(:has(time)) > span')]
    .filter((s) => !s.closest('a,[role="button"]')).map((s) => textOf(s)).filter(Boolean).join('\n');
  // Steam のレビュー: 1 件の枠（押せる部品 role="button"）の中で、区切りの線（hr）のすぐ前の箱が本文の箱（線のあとは「参考になりましたか」の欄、
  // 前は日付・おすすめ・遊んだ時間・投稿者）。区切りの線は枠の中の最後の hr（本文の中の [hr] は、区切りより前にある）。
  // 箱から、文を直に持たない div の中を、子の div が文のほとんど（9 割以上、残りは 20 字まで）を持つあいだだけ下り、
  // その内側の文のかたまりを取る（長いレビューに付く「もっと見る」のような短い字を入れない。太字や引用の中へは下りないので、本人の文を落とさない）。
  // 線が無い・箱がリンクやボタンの中なら取らない（投稿者の名前などを本文として送らない）。機械で付いたクラス名は変わりやすいので使わない
  const steamText = (el) => {
    const hrs = el.querySelectorAll('hr'), hr = hrs[hrs.length - 1], box = hr && hr.previousElementSibling;
    if (!box || box.closest('a,button')) return '';
    let e = box;
    for (;;) {
      if (e.localName !== 'div' || [...e.childNodes].some((c) => c.nodeType === 3 && c.data.trim())) break;
      const n = e.textContent.trim().length;
      const k = n && [...e.children].find((c) => c.localName === 'div' && !c.matches('[role="button"]') && c.textContent.trim().length >= n * 0.9);
      if (!k || n - k.textContent.trim().length > 20) break;
      e = k;
    }
    return textOf(e);
  };
  // カクヨムの各話の本文: 1 行が 1 つの p で、空行は p.blank（か中身の無い p）。空行で区切ったかたまりを 1 件にする
  // （作品の本文の問い F1 は「1 段落」を前提にしているので、1 行ずつでなく空行までのまとまりで聞く。依頼の数も減る）。
  // かたまりの行は、どれも同じ文を持つ（答えは 1 回で、行ごとに隠す）。空行の無い長いかたまりは KAKU_MAX 字で区切る。
  // かたまりの先頭の行に data-jevhead を付け、たたんだときの札はそこにだけ出す（content.css）。押すと同じかたまりの行が全部開く
  const KAKU_MAX = 800, kakuMemo = new WeakMap();
  let kakuGen = 0; // 読み取りの回（scanSite・quick が上げる）。同じ回のうちは、本文が変わったかを確かめ直さない（行ごとに本文全体を数えない）
  const kakuBlank = (p) => p.localName !== 'p' || p.classList.contains('blank') || !p.textContent.trim();
  function kakuyomuText(el) {
    const body = el.parentElement;
    if (!body) return '';
    let m = kakuMemo.get(body);
    if (m && m.gen === kakuGen) return m.map.get(el) || '';
    const sig = `${body.childElementCount}:${body.textContent.length}`;
    if (m && m.sig === sig) { m.gen = kakuGen; return m.map.get(el) || ''; }
    {
      const map = new Map();
      let cur = [], len = 0;
      const flush = () => {
        if (!cur.length) return;
        const text = cur.map((p) => textOf(p)).join('\n');
        cur.forEach((p, i) => { map.set(p, text); if (i === 0) { if (!p.hasAttribute('data-jevhead')) p.setAttribute('data-jevhead', ''); } else if (p.hasAttribute('data-jevhead')) p.removeAttribute('data-jevhead'); });
        cur = []; len = 0;
      };
      for (const p of body.children) {
        if (kakuBlank(p)) { flush(); continue; }
        const n = p.textContent.length;
        if (cur.length && len + n > KAKU_MAX) flush();
        cur.push(p); len += n;
      }
      flush();
      m = { sig, map, gen: kakuGen }; kakuMemo.set(body, m);
    }
    return m.map.get(el) || '';
  }
  // skip = 拾わない投稿。ダイレクト（宛先の人だけに見える）の投稿・返信と、ダイレクトの一覧の行。
  // Mastodon は公開範囲をクラス（status-direct・status__wrapper-direct・detailed-status-direct）に出す。投稿の要素の外側か内側にあれば拾わない
  const MASTODON = [
    { post: 'article[data-variant], div.status[data-id], .detailed-status', text: '[class*="status_content__text"], .status__content__text',
      skip: '.status-direct, .status__wrapper-direct, .detailed-status-direct, .detailed-status__wrapper-direct, .conversation' },
  ];
  const skipped = (el, r) => !!r.skip && (!!el.closest(r.skip) || !!el.querySelector(r.skip));
  const SITES = [
    { host: /(^|\.)(x|twitter)\.com$/, rules: [
      { post: 'article[data-testid="tweet"]', text: '[data-testid="tweetText"]' },
      { post: 'main article:not([data-testid])', text: 'div[dir="auto"]' }, // ログインしていないときの画面
    ] },
    { host: /(^|\.)bsky\.app$/, rules: [{ post: '[data-testid^="feedItem-by-"], [data-testid^="postThreadItem-by-"]', text: '[data-testid="postText"], div[data-word-wrap="1"]' }] },
    { host: /(^|\.)youtube\.com$/, rules: [
      { post: 'ytd-comment-view-model', text: '#content-text' }, // 動画・ショートのコメントと返信
      { post: 'ytd-backstage-post-thread-renderer', text: 'ytd-backstage-post-renderer #content-text' }, // コミュニティ投稿
      { post: 'yt-live-chat-text-message-renderer', text: '#message', compact: true, live: true }, // ライブチャット（/live_chat の枠の中）。live = 配信のチャット用の問いで聞く（自分のキーの経路だけ）
      { post: 'ytd-rich-item-renderer', text: '.ytLockupMetadataViewModelTitle, h3.shortsLockupViewModelHostMetadataTitle, #video-title' },
      { post: 'ytd-watch-next-secondary-results-renderer yt-lockup-view-model', text: '.ytLockupMetadataViewModelTitle' },
      { post: 'ytd-video-renderer', text: '#video-title' },
      { post: 'grid-shelf-view-model .ytGridShelfViewModelGridShelfItem', text: 'h3.shortsLockupViewModelHostMetadataTitle' }, // 検索結果のショート
      { post: 'ytm-comment-renderer', text: 'p.YtmCommentRendererText' }, // m.youtube.com
      { post: 'ytm-video-with-context-renderer', text: 'h3.media-item-headline' },
    ] },
    { host: /^www\.nicovideo\.jp$/, nico: true, rules: [
      { post: 'section:has(> header [aria-label^="コメントリスト"]) div[data-index]', text: 'p[tabindex="0"]' },
      { post: 'div[data-decoration-video-id][data-anchor-href^="/watch/"]', text: 'a.lc_2, div.lc_1' },
    ] },
    { host: /^live\.nicovideo\.jp$/, rules: [{ post: '.comment-panel [role="row"][data-comment-type]', text: '.comment-text', compact: true, fixedRow: true }] },
    { host: /^dic\.nicovideo\.jp$/, rules: [{ post: 'dd.st-bbs_resbody', text: '.bbs_resbody_inner' }], generic: true },
    { host: /(^|\.)reddit\.com$/, rules: [
      { post: 'article:has(> shreddit-post), shreddit-post:not(article > shreddit-post)', text: 'shreddit-post > [slot="title"], [id^="t3_"][id$="-post-rtjson-content"]' },
      // コメントの本文の箱は、コメントの要素の何段か下にある（直下とは限らない）。返信は本文の箱の外（兄弟の側）なので巻き込まない
      { post: 'shreddit-comment [slot="comment"], shreddit-comment-lite [slot="comment"]', self: true },
      { post: 'div.thing.link', text: 'a.title, .expando .usertext-body .md' }, // old.reddit.com
      { post: 'div.thing.comment > .entry', text: '.usertext-body .md' },
    ] },
    { host: /^news\.yahoo\.co\.jp$/, rules: [{ post: 'article:has(> div > button[aria-label*="報告"])', text: ':scope > div > p' }] },
    { host: /(^|\.)5ch\.(net|io)$/, rules: [{ post: 'div.post[data-id]', text: '.post-content' }] },
    { host: /(^|\.)open2ch\.net$/, rules: [{ post: '.thread dl[val]', text: ':scope > dd.mesg.body' }] },
    { host: /^news\.ycombinator\.com$/, rules: [{ post: 'tr.athing.comtr td.default', text: '.commtext' }, { post: 'table.fatitem', text: '.toptext' }] },
    { host: /(^|\.)threads\.(com|net)$/, rules: [{ post: 'div[data-pressable-container]', textFn: threadsText }] },
    { host: /^togetter\.com$/, rules: [{ post: 'div.list_box.type_tweet', text: 'p.tweet' }], generic: true },
    // カクヨム: 各話の本文（作品の本文の組 q5f）と、応援コメント・作者の返事（ふつうの組）。各話のページは、本文の入れ物（#content）の
    // クラス名に sidebar の語があり、汎用検出が中ごと飛ばすので規則で拾う。ランキング・作品のページ・レビューは汎用検出のまま
    { host: /^kakuyomu\.jp$/, rules: [
      { post: '.widget-episodeBody > p:not(.blank)', textFn: kakuyomuText, fic: true },
      { post: '.widget-cheerComment-body', text: 'p:not(.widget-cheerComment-buttons)' },
    ], generic: true },
    // Steam のストアのゲームのページ: レビューの欄の 1 件ずつ（汎用検出は押せる部品の中を飛ばすので、規則で拾う）。ほかの所は汎用検出のまま
    { host: /^store\.steampowered\.com$/, rules: [{ post: '#app_reviews_hash [role="list"] > div > [role="button"][tabindex]', textFn: steamText }], generic: true },
  ];

  // 汎用検出を自動では使わないホスト（個人的な文面が出やすい所）。設定の「使わないサイト」とは別の安全側の網。
  // 登録ドメインより左のラベルだけを見る（.id / .my のような国別ドメインを巻き込まない）。
  function privateHost(h) {
    if (!h.includes('.') || /^[\d.]+$/.test(h) || h.startsWith('[') || /\.(local|internal|lan|home|corp|test|localhost)$/.test(h)) return true;
    const L = h.split('.'), n = L.length;
    const drop = n >= 3 && L[n - 1].length === 2 && /^(co|com|ne|or|ac|go|gr|ed|lg|net|org|gov|edu)$/.test(L[n - 2]) ? 3 : 2;
    const sub = L.slice(0, Math.max(0, n - drop)), reg = L[Math.max(0, n - drop)] || '';
    const WORD = /^(id|my|pay|payments|card|auth|sso|mail|webmail|portal|console|admin|account|accounts|myaccount|login|signin|secure|member|members|mypage|chat|messages|messenger|ib|direct|netbank|bank|wallet|vpn|intra|intranet|passwords)$/;
    const PART = /^(bank|login|signin|webmail|netbk|intranet|mypage|secure|card|sec)$/;
    if (sub.some((l) => WORD.test(l) || l.split('-').some((p) => PART.test(p)))) return true;
    return /bank|ginko|shinkin|netbk|securities|kabu|-sec$|-card$/.test(reg);
  }
  const hostIsPrivate = privateHost(host) || privateHost(topHost);

  // 基本の問いの組は点数の束の札 qv で決まる（q2 = 無料枠の今の 3 問 / q3 = 自分のキーの新しい 3 問。鍵と名前は defaults.js の JEV_QSETS）
  const DEFAULTS = { joke: false, enabled: true, consent: false, threshold: globalThis.JEV_THRESHOLD, mode: globalThis.JEV_MODE, cats: globalThis.jevCats(), generic: true, nicoDanmaku: true, mute: [], allow: [], topics: globalThis.jevTopicSet(), exclude: globalThis.JEV_DEFAULT_EXCLUDE, sites: globalThis.JEV_DEFAULT_SITES };
  const MAX_TEXT = 3000;
  const DWELL_MS = 400; // 画面の近くにこれだけ留まったら送る（勢いよく通り過ぎた分は送らない）
  const SETTLE_MS = 1500; // 文が書き換わった要素は、これだけ落ち着いてから送る
  const BUCKET = { cap: 40, perSec: 3 }; // 1 ページが送れる速さ
  const SCORE_CACHE_MAX = 3000;
  const RETRY_MS = 45000;

  let settings = DEFAULTS;
  let site = SITES.find((s) => s.host.test(host)) || null;
  let postSel = '';
  const state = new WeakMap(); // 要素 -> { text, key, scores, sent, opt, notBefore, chg }
  const scored = new Set(); // 点数の付いた要素（設定が変わったときに塗り直す）
  const due = new Map(); // 画面の近くにあって、まだ送っていない要素 -> 送ってよい時刻
  const failed = new Set(); // 判定に失敗した要素（あとで聞き直す）
  const gaveUp = new Set(); // 続けて失敗したので、設定が変わるまで聞き直さない要素
  const genericEls = new Set(); // 汎用検出で追っている要素
  // 覚え書き・問い合わせ中・順番待ちの鍵は「その行の組の版＋本文」（ckey）。ニコニコの視聴ページでは、流れるコメント（q4n）とコメントリスト（q4）が同じ文になるため
  const scoreCache = new Map(); // 鍵 -> 点数（描き直された同じ投稿を聞き直さない）
  const pending = new Map(); // 本文 -> 問い合わせ中の Promise（同じ文を同時に 2 回聞かない）
  const revealed = new Set(); // 自分で開いた本文
  const counted = new Set(); // 「隠した」に数えた本文
  let alive = true;
  let tokens = BUCKET.cap, tokenAt = Date.now();

  const send = (msg) => {
    if (!alive) return Promise.resolve(null);
    try {
      return chrome.runtime.sendMessage(msg).catch(() => null);
    } catch {
      alive = false; // 拡張機能が更新・再読み込みされた
      return Promise.resolve(null);
    }
  };

  // 聞く価値のない文は空にする: 短すぎ・同じ字の繰り返し（「www」「8888」）・宛先だけ・記号だらけ（AA）
  const CJK = /[\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF\uFF66-\uFF9F]/;
  function usable(text) {
    const body = text.replace(/(^|\s)@[^\s@]+/gu, ' ');
    const letters = body.replace(/[^\p{L}\p{N}]/gu, '');
    const cjk = CJK.test(letters);
    if (letters.length < (cjk ? 2 : 4) || new Set(letters).size < (cjk ? 2 : 3)) return '';
    if (text.length >= 40) { // 長いのに字がまばら = アスキーアート。短い文の「！！！」や絵文字は対象にしない
      const dense = body.replace(/[\s\p{Extended_Pictographic}\uFE0F\u200D]/gu, '');
      if (dense.length && body.replace(/[^\p{L}\p{N}\p{M}]/gu, '').length / dense.length < 0.5) return '';
    }
    let t = text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) : text;
    if (t.toWellFormed) t = t.toWellFormed(); // 絵文字の途中で切れた半端な符号を残さない
    return t;
  }

  const hostMatch = (h, x) => x && (h === x || h.endsWith('.' + x));
  const excluded = () => (settings.exclude || []).some((x) => hostMatch(host, x) || hostMatch(topHost, x));
  // 「使うサイト」に入っているか（枠の中は、枠か親のどちらかが入っていればよい）
  const listed = () => (settings.sites || []).some((x) => hostMatch(host, x) || hostMatch(topHost, x));
  const active = () => settings.enabled && globalThis.jevConsented(settings) && !excluded() && (listed() || settings.generic);
  // ログイン画面らしさ: 見えているパスワード欄がある（1 秒だけ覚えておく）
  let pwAt = 0, pwSeen = false;
  function loginPage() {
    const now = Date.now();
    if (now - pwAt < 1000) return pwSeen;
    pwAt = now; pwSeen = false;
    const docs = [document];
    if (!isTop && sameOriginAsTop) { try { docs.push(window.top.document); } catch {} }
    for (const d of docs) for (const i of d.querySelectorAll('input[type="password"], input[autocomplete~="current-password"], input[autocomplete~="new-password"], input[autocomplete~="one-time-code"]')) if (!i.checkVisibility || i.checkVisibility()) { pwSeen = true; return true; }
    return false;
  }
  // 汎用検出: 対応サイトでない・除外でない・個人的らしいホストでない・ログイン画面でない・親と別オリジンの枠（広告など）でない
  // 自分で「使うサイト」に足した所は、ホスト名からの推測（銀行・ログインらしい）より本人の指定を優先する。パスワード欄の確認は残す
  const genericStatic = () => active() && (!site || site.generic) && sameOriginAsTop
    && (!hostIsPrivate || listed()) && document.designMode !== 'on' && !(document.body && document.body.isContentEditable); // 枠まるごとのエディタ
  const genericOk = () => genericStatic() && !loginPage();
  const allowed = (st) => (st.opt.generic ? genericOk() : active());

  // 隠すかの決まりは defaults.js の jevVerdict の 1 か所（ふつうの決まり → 包み紙 → 話題の行。ポップアップの「文で試す」も同じ）
  const verdict = (scores) => globalThis.jevVerdict(scores, scores.topics, settings, pagePt());
  // 目隠しの札の文は鍵から（ページの言語でなく、ブラウザの言語）。日本語は今の並びのまま
  // ミュートの語と許可する語。許可する語が入っている文は AI の判定（3 問・話題・荒らし）では隠さない。ミュートの語には勝たない（ミュートが先）
  // 当たりは defaults.js の jevWordStop の 1 か所（ポップアップの「文で試す」も同じ）。語の小文字の写しは、設定が変わったときに 1 回だけ作る
  let wordL = null;
  const stopOf = (text) => {
    if (!wordL || wordL.s !== settings) wordL = { s: settings, m: globalThis.jevWordList(settings.mute), a: globalThis.jevWordList(settings.allow) };
    return globalThis.jevWordStop(text, wordL.m, wordL.a);
  };
  const muteHit = (text) => { const w = stopOf(text); return (w && w.mute) || ''; };
  // 話題で隠した所は、短い呼び名で。「攻撃的な文を隠す」で隠したときは、当たった分類と点数も出す（例: 政治の話・口論 31%）
  const labelOf = (v) => (v.by === 'topic'
    ? (v.th.mode === 'strict'
      ? globalThis.jevT('label_topicStrict', globalThis.jevTopicLabel(v.th.topic), globalThis.jevCatName(v.th.qv, v.th.cat, false, settings.customQuestions), Math.round(v.th.max * 100))
      : globalThis.jevT('label_topicHide', globalThis.jevTopicLabel(v.th.topic)))
    : globalThis.jevT('label_jev', globalThis.jevCatName(v.qv, v.top, false, settings.customQuestions), Math.round(v.score * 100))); // 包み紙・ほかの視聴者への罵りも、その分類の名前と点数で出す

  // ---- このタブの件数（背景がタブごとに足す。アイコンの件数とポップアップに出る）: 調べた文と隠した文。同じ文は 1 つ ----
  const looked = new Set(); // 調べた（点数が付いた・ミュートの語に当たった）本文
  const tally = { seen: 0, hid: 0 }, total = { seen: 0, hid: 0 }; // tally = まだ送っていない分 / total = このページの累計
  let tallyTimer = null;
  function tallyFlush() {
    tallyTimer = null;
    if (!tally.seen && !tally.hid) return;
    if (document.prerendering) { tallyTimer = setTimeout(tallyFlush, 1000); return; } // 先読みのあいだは、いま見えているページの件数に足さない
    send({ type: 'cnt', seen: tally.seen, hid: tally.hid });
    tally.seen = tally.hid = 0;
  }
  const tallySoon = () => { if (!tallyTimer) tallyTimer = setTimeout(tallyFlush, 1000); }; // 1 件 1 通にしない
  const look = (text) => { if (looked.has(text)) return; if (looked.size > 50000) looked.clear(); looked.add(text); tally.seen++; total.seen++; tallySoon(); };
  // 隠した文に数える（敵意の判定・話題の行・ミュートの語のどれでも。開いて表示に戻しても減らさない）
  const countHid = (text) => { if (counted.has(text)) return; counted.add(text); tally.hid++; total.hid++; tallySoon(); };

  function unhide(el) {
    if (el.hasAttribute('data-jevh')) { G.unhide(el); el.removeAttribute('data-jevc'); }
  }
  function apply(el) {
    const st = state.get(el);
    const ok = st && allowed(st) && !revealed.has(st.text);
    // ミュートの語（自分で登録）が入っていれば、jev の点数に関係なく隠す
    const ws = ok ? stopOf(st.text) : null;
    const v = ws && ws.mute ? { hide: true, mute: true } : ws && ws.allow ? null : ok && st.scores ? verdict(st.scores) : null;
    if (!v || !v.hide) { unhide(el); return; }
    const mode = settings.mode === 'remove' && !st.opt.fixedRow ? 'remove' : 'collapse';
    const label = v.mute ? globalThis.jevT('label_mute') : labelOf(v);
    if (!label) return; // 文が引けない（拡張機能を読み込み直したあとの古いタブ）: 今の札のまま、付け替えない
    if (el.getAttribute('data-jevh') !== mode || el.getAttribute('data-jevh-label') !== label) {
      if (st.opt.compact) el.setAttribute('data-jevc', '');
      G.hide(el, label, mode, !!st.opt.generic);
    }
    countHid(st.text);
  }


  const incognito = !!(chrome.extension && chrome.extension.inIncognitoContext); // シークレットの窓では、ページの種類（URL と題）を聞かない
  // ページの印: # より後ろと、共有・追跡用の印（同じページを別のページにしてしまう）を落とす。ページを決める ?v= や検索語は残す
  const TRACK = /^(utm_\w+|fbclid|gclid|igshid|si|s|t|ref|ref_src|ref_url|feature|from|pp)$/;
  let urlMemo = ['', ''];
  const pageUrl = () => {
    const href = location.href;
    if (urlMemo[0] === href) return urlMemo[1];
    let out = href.split('#')[0];
    try { const u = new URL(out); for (const k of [...u.searchParams.keys()]) if (TRACK.test(k)) u.searchParams.delete(k); out = u.origin + u.pathname + (u.searchParams.size ? '?' + u.searchParams : ''); } catch {}
    urlMemo = [href, out];
    return out;
  };
  window.addEventListener('pagehide', () => { clearTimeout(tallyTimer); tallyFlush(); });

  // 行の種類: 配信のチャットの規則は live、ほかは site（流れるコメントは nico の道で別に渡す）。compact では決めない（ニコ生の行も compact）
  // 作品の本文の規則（opt.fic）は fic。ほかのふつうの行は、ページの種類（P）で fic・ref・fan か site（pageKind）
  // チェック「冗談を表示させやすくする」が入なら、流れるコメント・配信のチャットは nicoj・livej の組（vp を聞かない）
  const nicoKind = () => (settings.joke ? 'nicoj' : 'nico');
  const kindOf = (opt) => (opt && opt.live ? (settings.joke ? 'livej' : 'live') : opt && opt.fic ? 'fic' : pageKind());
  // 攻撃とみなさない語: 文に入っている語（背景も同じ当たりで、注を足すか中継に渡す）。当たった語も鍵に入れる
  const nwOf = (text) => globalThis.jevNotAttackHits(text, settings.notAttack); // 無料枠でも（3.2.0。中継が注を足す）
  const nwKey = (text) => JSON.stringify(nwOf(text));
  const sameNw = (scores, text) => JSON.stringify((scores && scores.nw) || []) === nwKey(text); // 答えが、今の設定での当たりで聞いたものか
  const ckey = (text, kind) => `${curQv(kind)}\n${nwKey(text)}\n${text}`;
  const twins = new Map(); // 鍵 -> その文を持って順番を待っている要素（答えが来たら全部に当てる）
  function remember(text, scores, src, kind) {
    look(text);
    if (scores.qv !== curQv(kind) || !sameNw(scores, text)) return; // 経路が変わる前に出した問い合わせの答え（古い組）・攻撃とみなさない語の当たりが変わる前の答え: 覚えず、当てもしない（聞き直しの答えを待つ）
    const k = ckey(text, kind);
    scoreCache.set(k, scores);
    if (scoreCache.size > SCORE_CACHE_MAX) scoreCache.delete(scoreCache.keys().next().value);
    const set = twins.get(k);
    if (!set) return;
    twins.delete(k);
    const hit = [];
    for (const el of set) {
      const st = state.get(el);
      if (!st || st.text !== text || !el.isConnected) continue;
      if (st.scores && st.scores.qv === scores.qv && (st.scores.topics || !scores.topics)) continue; // もう答えを持っている（組が違うとき・話題の点数だけ後から来たときは入れ替える）
      st.scores = scores; st.sent = true;
      due.delete(el); io.unobserve(el); scored.add(el);
      hit.push(el);
    }
    for (const el of hit) apply(el);
  }
  // 同じ組の同じ文は 1 回だけ背景に聞く。kind は行の種類（site・nico・live）
  function ask(text, low, kind = 'site') {
    const k = ckey(text, kind);
    const c = scoreCache.get(k);
    if (c) return Promise.resolve({ scores: c });
    let p = pending.get(k);
    if (!p) {
      p = send({ type: 'judge', text, low, kind }).then((r) => {
        // 点数の束には、どの組の点数かの札 qv をいつも入れる（札の無い返事は q2）。話題の点数も束に入れて持ち回る
        if (r && r.scores) { r.scores = { ...r.scores, qv: r.qv || 'q2', nw: Array.isArray(r.nw) ? r.nw : [] }; if (r.topics) Object.assign(r.scores, { topics: r.topics, tsrc: r.tsrc || '' }); remember(text, r.scores, r.src, kind); }
        return r;
      }).finally(() => pending.delete(k));
      pending.set(k, p);
    }
    return p;
  }

  let retryTimer = null;
  let dayTimer = null;
  function rearm(fresh) { // 失敗した要素を、画面の近くにあれば聞き直せる状態に戻す。fresh = 設定が変わった（諦めた要素も、回数を数え直して聞き直す）
    clearTimeout(retryTimer); retryTimer = null;
    if (fresh) { for (const el of gaveUp) { const st = state.get(el); if (st) st.tries = 0; failed.add(el); } gaveUp.clear(); }
    for (const el of failed) { if (el.isConnected && state.get(el)) io.observe(el); }
    failed.clear();
  }
  // ミュートの語が入っている要素は、点数なしで「隠す」に決める。許可する語が入っている要素は、点数なしで「隠さない」に決める（ミュートが先）
  // どちらも jev には送らない
  function muted(el, st) {
    const ws = stopOf(st.text);
    if (!ws) return false;
    const mw = ws.mute || '', aw = ws.allow || '';
    if (mw) st.mute = mw; else st.allow = aw;
    st.sent = true;
    look(st.text);
    due.delete(el); io.unobserve(el); scored.add(el);
    apply(el);
    return true;
  }
  function request(el) {
    const st = state.get(el);
    if (!st || st.sent || !st.text) return;
    st.sent = true;
    if (muted(el, st)) return; // ミュートの語・許可する語が入っている: jev には送らない
    if (topicNeed && !needTopics()) topicNeed = false; // 話題を切にした等。次に要るようになったとき、聞き直しが走るように
    ask(st.text, !!st.opt.compact, kindOf(st.opt)).then((r) => {
      if (state.get(el) !== st) return; // 答えの前に要素の文が入れ替わった
      if (!r || !r.scores) {
        st.sent = false;
        if (alive && el.isConnected) {
          // キーなし・上限などは設定か日付が変わるまで待つ。それ以外は少し置いて聞き直す。続けて失敗したら（毎回断られる文・長い不通）、設定が変わるまで聞かない
          const next = r && r.fatal ? 'day' : globalThis.jevAfterFail(st.tries = (st.tries || 0) + 1);
          if (next === 'stop') { gaveUp.add(el); return; }
          failed.add(el);
          if (next === 'day') armDay(); else if (!retryTimer) retryTimer = setTimeout(rearm, RETRY_MS);
        }
        return;
      }
      if (r.scores.qv !== curQv(kindOf(st.opt)) || !sameNw(r.scores, st.text)) { requeue(el, st); return; } // 待つあいだに経路・攻撃とみなさない語が変わった: 新しい組で聞き直す
      st.scores = r.scores;
      scored.add(el);
      apply(el);
    });
  }

  function armDay() { // 1 日の上限で止まったものは、日付が変わったら聞き直す（手元の 0 時と、無料枠の日本時間の午前 9 時の早いほう）
    if (dayTimer) return;
    const now = Date.now();
    dayTimer = setTimeout(() => { dayTimer = null; refresh(); }, globalThis.jevNextDayAt(now) - now);
  }

  // 送る番: 留まった時間・落ち着いた時間・送る速さの上限を満たしたものから
  let pumpTimer = null;
  function pump() {
    pumpTimer = null;
    const now = Date.now();
    tokens = Math.min(BUCKET.cap, tokens + ((now - tokenAt) / 1000) * BUCKET.perSec); tokenAt = now;
    let waiting = false;
    const ptw = ptWaiting();
    for (const [el, t] of due) {
      const st = state.get(el);
      if (!st || !el.isConnected || st.sent) { due.delete(el); continue; }
      if (!allowed(st)) continue; // 設定が戻れば refresh() が回し直す
      if (ptw && !st.opt.live && !st.opt.fic) { waiting = true; if (isTop && pt.state === 'idle' && t <= now && !document.prerendering) startPt(); continue; } // ページの種類を待つ（ふつうの行だけ。先読みのあいだは聞かない）
      if (t > now) { waiting = true; continue; }
      // 同じ文の依頼がもう出ている（カクヨムの本文のかたまりの行など）: 送りはしないので、送る速さの枠を使わない
      const dup = pending.has(ckey(st.text, kindOf(st.opt)));
      if (!dup) { if (tokens < 1) { waiting = true; continue; } tokens -= 1; }
      due.delete(el); io.unobserve(el);
      request(el);
    }
    if (waiting) pumpTimer = setTimeout(pump, 200);
  }
  const kick = () => { if (!pumpTimer) pumpTimer = setTimeout(pump, 200); };

  const io = new IntersectionObserver((ents) => {
    const now = Date.now();
    for (const e of ents) {
      const el = e.target, st = state.get(el);
      if (!e.isIntersecting || !st) { due.delete(el); continue; }
      due.set(el, Math.max(now + DWELL_MS, st.notBefore || 0));
    }
    if (due.size) kick();
  }, { rootMargin: '100% 0px' }); // scrollMargin は足さない: ページ全体が「近い」扱いになり、歯止めが効かなくなる（実測）

  function untrack(el) {
    unhide(el);
    io.unobserve(el); due.delete(el); failed.delete(el); gaveUp.delete(el); scored.delete(el); genericEls.delete(el); state.delete(el);
  }

  const keyOf = (text) => text.replace(/[\d\s]+/g, ''); // 数字だけが動く文（カウンタ・時刻）は同じ文として扱う
  function track(el, text, opt) {
    const st = state.get(el);
    const key = keyOf(text);
    if (st && (st.text === text || (text && st.key === key))) return;
    const now = Date.now();
    const next = { text, key, scores: null, sent: false, opt, notBefore: 0, chg: null };
    if (st && st.text) { // 文が書き換わった。落ち着くまで待ち、書き換わり続ける要素は相手にしない
      const c = st.chg && now - st.chg.t0 < 60000 ? { n: st.chg.n + 1, t0: st.chg.t0 } : { n: 1, t0: now };
      next.chg = c;
      next.notBefore = now + SETTLE_MS;
    }
    state.set(el, next);
    scored.delete(el); due.delete(el); failed.delete(el); gaveUp.delete(el); io.unobserve(el);
    unhide(el); // 中身が入れ替わった要素の古い目隠しを外す
    if (!text) return;
    if (muted(el, next)) return;
    const k = ckey(text, kindOf(opt));
    const c = scoreCache.get(k);
    if (c) { next.scores = c; next.sent = true; scored.add(el); apply(el); return; }
    if (next.chg && next.chg.n > 3) {
      if (opt.generic) return; // 汎用検出: 書き換わり続ける文（時計・打ちかけの下書きの写しなど）は相手にしない
      next.notBefore = now + Math.min(60000, SETTLE_MS * 2 ** (next.chg.n - 3)); // 使い回される行: 間を空けて聞く
    }
    let set = twins.get(k);
    if (!set) twins.set(k, set = new Set());
    set.add(el);
    io.observe(el);
  }
  const prune = () => {
    for (const s of [scored, genericEls, failed, gaveUp]) for (const el of s) if (!el.isConnected) s.delete(el);
    if (twins.size > 2000) twins.clear();
  };

  // ---- ページの種類（P）: 文を判定する前に 1 回だけ「どんな種類のページか」を聞き、ふつうの行の組の頭の 1 文を種類で替える ----
  // トップの枠がページ（URL）ごとに 1 回聞く（URL が変わったら聞き直す）。シークレットの窓では聞かない（URL と題を送らない）。
  // 答えが来るまで、ふつうの行は待つ（上限 PT_WAIT。過ぎたら、種類なし = ふつうの問いで聞く。あとから答えが来て種類が違えば、聞き直す）。
  // 枠の中の文は、背景がタブごとに覚えたトップの種類を使う（待たない）
  const PT_WAIT = 4000;
  const pt = { url: '', state: 'idle', kind: 'site', pt: '', ps: null, at: 0 };
  let framePt = null; // 枠の中: トップの種類 { kind, pt, ps }
  let frameUntil = 0; // 枠の中: トップの種類をここまで待つ（背景がまだ持っていないとき）
  // 作品の本文の規則があるホスト（AO3）では、ページの種類を聞かない: 規則が先で、本文の外（前書き・あとがき・読者のコメント）はふつうの問い（査読の直し）
  const ptOn = () => !incognito && active() && !ficBodyNow();
  const ptUrl = () => pageUrl().slice(0, 300);
  function pagePt() {
    if (ficBodyNow()) return '';
    if (!isTop) return framePt ? String(framePt.pt || '') : '';
    return ptOn() && pt.state === 'done' && pt.url === ptUrl() ? String(pt.pt || '') : '';
  }
  function pageKind() {
    if (ficBodyNow()) return 'site';
    if (!isTop) return framePt ? globalThis.jevKind(framePt.kind) : 'site';
    return ptOn() && pt.state === 'done' && pt.url === ptUrl() ? globalThis.jevKind(pt.kind) : 'site';
  }
  // ふつうの行を待たせるか（トップの枠だけ）。URL が変わっていたら、種類を聞き直す状態に戻す
  function ptWaiting() {
    if (!isTop) return ptOn() && !framePt && Date.now() < frameUntil; // 枠の中: トップの答えが配られるまで（上限まで）待つ
    if (!ptOn()) return false;
    const u = ptUrl();
    if (pt.url !== u) Object.assign(pt, { url: u, state: 'idle', kind: 'site', pt: '', ps: null, at: 0 });
    if (pt.state === 'done') return false;
    if (pt.state === 'asking' && Date.now() - pt.at > PT_WAIT) { Object.assign(pt, { state: 'done', kind: 'site', pt: '', ps: null }); return false; } // 待つのは上限まで
    return true;
  }
  // 最初の文: 送る番を待っている、ふつうの行の文（usable を通り、ミュート・許可の語に当たらず、打ちかけの写しでないもの）を、ページの上からの位置の順に 6 件
  function startPt() {
    Object.assign(pt, { state: 'asking', at: Date.now() });
    const url = pt.url, list = [];
    const now = Date.now();
    for (const [el, t] of due) {
      const st = state.get(el);
      if (!st || st.sent || !st.text || !el.isConnected || st.opt.live || st.opt.fic || t > now || !allowed(st)) continue; // 送る条件を満たした文だけ（止めている汎用検出の文・通り過ぎただけの文は入れない。査読の直し）
      list.push([el.getBoundingClientRect().top + scrollY, st.text]);
    }
    const first = list.sort((a, b) => a[0] - b[0]).slice(0, 6).map(([, t]) => t.replace(/\s+/g, ' ').slice(0, 160)).join(' / ').slice(0, 900);
    send({ type: 'pagetype', url, title: String(document.title || '').slice(0, 200), first }).then((r) => {
      if (pt.url !== url) return; // 待つあいだに別のページへ移った
      Object.assign(pt, r && r.kind ? { state: 'done', kind: globalThis.jevKind(r.kind), pt: String(r.pt || ''), ps: r.ps || null } : { state: 'done', kind: 'site', pt: '', ps: null });
      syncKinds(); // 種類の違う答えを持つ要素を聞き直す（上限を過ぎてから来た答え・SPA で URL が変わる前に点数の付いた要素）
      kick();
    });
  }
  // 種類が変わった（あとから来た答え・枠の中への知らせ）: 今の組と違う点数を持つ要素を、新しい組で聞き直す
  function syncKinds() {
    let n = 0;
    for (const el of [...scored]) {
      const st = state.get(el);
      if (!st || !st.scores || !el.isConnected) continue;
      if (st.scores.qv === curQv(kindOf(st.opt))) { apply(el); continue; }
      requeue(el, st); n++;
    }
    if (n) kick();
  }
  if (!isTop) {
    try { chrome.runtime.onMessage.addListener((m) => { if (m && m.type === 'pt') { framePt = { kind: m.kind, pt: m.pt, ps: m.ps || null }; syncKinds(); } }); } catch {}
  }

  // ---- 対応サイト ----
  function ruleText(el, r) {
    if (r.textFn) return r.textFn(el);
    const parts = [];
    let last = null;
    if (r.text) for (const n of el.querySelectorAll(r.text)) {
      if (last && last.contains(n)) continue; // 入れ子で当たったものは外側だけ
      if (n.closest(r.post) !== el) continue; // 中に入っている別の投稿（引用など）の文は取らない
      last = n;
      const t = textOf(n);
      if (t) parts.push(t);
    }
    if (!parts.length && r.self) return textOf(el);
    return parts.join('\n');
  }
  function scanSite() {
    if (!site || !active()) return;
    kakuGen++;
    for (const r of site.rules) {
      let list;
      try { list = document.querySelectorAll(r.post); } catch { continue; }
      for (const el of list) {
        if (skipped(el, r)) { if (state.has(el)) untrack(el); continue; } // 送らない投稿（前に拾っていたら、目隠しも外して手放す）
        track(el, usable(ruleText(el, r)), r);
      }
    }
    prune();
  }
  // 答えを覚えている投稿が描き直されたときは、描画の前にその場で隠す（一瞬見える、を避ける）
  function quick(recs) {
    if (!scoreCache.size || !postSel || !active()) return;
    kakuGen++;
    const els = new Set();
    for (const rec of recs) {
      if (els.size > 60) break;
      const t = rec.target.nodeType === 1 ? rec.target : rec.target.parentElement;
      const outer = t && t.closest(postSel); // 投稿の中身だけが差し替わった場合
      if (outer) els.add(outer);
      for (const node of rec.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.matches(postSel)) els.add(node);
        for (const el of node.querySelectorAll(postSel)) { els.add(el); if (els.size > 60) break; }
      }
    }
    for (const el of els) for (const r of site.rules) {
      if (!el.matches(r.post)) continue;
      if (skipped(el, r)) break;
      const t = usable(ruleText(el, r));
      if (t && scoreCache.has(ckey(t, kindOf(r)))) track(el, t, r);
      break;
    }
  }
  let siteTimer = null, siteObserver = null;
  function startSite() {
    if (siteObserver || !site || !document.documentElement) return;
    try { postSel = site.rules.map((r) => r.post).join(','); document.querySelector(postSel); } catch { postSel = ''; }
    siteObserver = new MutationObserver((recs) => {
      quick(recs);
      if (siteTimer) return;
      siteTimer = setTimeout(() => { siteTimer = null; scanSite(); }, 300);
    });
    siteObserver.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    scanSite();
  }

  // ---- それ以外の全ページ（汎用検出） ----
  let watcher = null;
  const GENERIC_OPT = { generic: true };
  // F1: 作品の本文だと規則で分かる所（AO3 の章の本文）。汎用検出のかたまりのうち、本文の中にあるものだけ作品の本文の組で聞く（測ったのと同じ単位）。
  // 章の頭の概要・前書き・章の終わりのあとがき・読者のコメントは作者や読者の言葉なので外す（ページの種類より規則が先）
  // path があるものは、その道のページだけ（カクヨムは各話のページだけ。ランキングなどはページの種類で決める）。本文はカクヨムでは規則（fic: true）で拾う
  const FIC_BODY = [
    { host: /(^|\.)archiveofourown\.org$/, body: '#chapters > div.userstuff, #chapters div.userstuff.module[role="article"]', not: '.preface, #summary, #notes, .end.notes, .notes, #comments_placeholder, #feedback' },
    { host: /^kakuyomu\.jp$/, path: /^\/works\/[^/]+\/episodes\/[^/]+/, body: '.widget-episodeBody', not: '.widget-cheerComment, #episodeFooter' },
  ];
  const ficBodyNow = () => FIC_BODY.find((f) => f.host.test(host) && (!f.path || f.path.test(location.pathname))) || null;
  const GENERIC_FIC_OPT = { generic: true, fic: true };
  const inFic = (el) => { try { const f = ficBodyNow(); return !!f && !!el.closest(f.body) && !el.closest(f.not); } catch { return false; } };
  // 打っている最中の文（とその写し = プレビュー）は送らない。打った欄を覚えておき、欄の今の値と照らす（時間では切らない）
  const fieldVal = (f) => (typeof f.value === 'string' ? f.value : f.isContentEditable ? f.textContent : '');
  const drafts = new Map(); // 打った欄 -> [今の値, その字と数字]（値が変わったときだけ作り直す）
  document.addEventListener('input', (e) => {
    const t = e.composedPath ? e.composedPath()[0] : e.target;
    if (t && (typeof t.value === 'string' || t.isContentEditable) && !drafts.has(t)) drafts.set(t, ['', '']);
  }, true);
  function isDraft(text) {
    if (!drafts.size) return false;
    const vals = [];
    for (const [f, memo] of drafts) {
      if (!f.isConnected) { drafts.delete(f); continue; }
      const v = String(fieldVal(f) || '').slice(-20000);
      if (memo[0] !== v) { memo[0] = v; memo[1] = G.lettersOf(v); }
      if (memo[1]) vals.push(memo[1]);
    }
    return G.draftHit(text, vals);
  }
  let loginTimer = null;
  function waitLogin() { // ログイン画面が消えたら（モーダルを閉じた等）調べ直す
    if (loginTimer) return;
    loginTimer = setInterval(() => {
      if (!genericStatic()) { clearInterval(loginTimer); loginTimer = null; return; }
      if (loginPage()) return;
      clearInterval(loginTimer); loginTimer = null;
      if (watcher) { watcher.stop(); watcher = null; }
      syncGeneric(); kick(); announce();
    }, 2000);
  }
  function onUnits(units, roots) {
    if (!genericOk()) { announce(); if (genericStatic()) waitLogin(); return; }
    announce();
    const now = new Set(units.map((u) => u.el));
    for (const r of roots) { // 調べ直した範囲で、もう「かたまり」でなくなった要素の目隠しを外す
      if (r.nodeType !== 1) continue;
      for (const h of [r, ...r.querySelectorAll('[data-jevh]')]) {
        const st = state.get(h);
        if (st && st.opt.generic && !now.has(h)) untrack(h);
      }
    }
    for (const u of units) {
      const st = state.get(u.el);
      if (st && !st.opt.generic) continue; // 対応サイトの規則が持っている要素には触らない
      if (postSel && (u.el.closest(postSel) || u.el.querySelector(postSel))) continue; // 規則の投稿の中・外側も触らない
      if (isDraft(u.text)) continue;
      genericEls.add(u.el);
      track(u.el, usable(u.text), inFic(u.el) ? GENERIC_FIC_OPT : GENERIC_OPT);
    }
    prune();
  }
  function syncGeneric() {
    if (genericStatic()) {
      if (!watcher && document.body) watcher = G.watch(onUnits, { maxText: MAX_TEXT });
    } else if (watcher) {
      watcher.stop(); watcher = null;
      for (const el of [...genericEls]) untrack(el);
    }
  }

  // ---- ニコニコ動画の流れるコメント（canvas）。nico-main.js がページ側で受け渡しと描画の止めを担当 ----
  // 動画全体を一度に聞かない: 再生位置の少し先までを、再生に合わせて聞いていく。裏のタブでは聞かない。
  const NICO = { ahead: 120000, behind: 2000, workers: 4, perPage: 3000 };
  const nico = { gen: 0, scores: new Map(), muted: new Map(), lastBlock: '', queue: [], busy: 0, asked: 0, timer: null, path: '', stopped: false, stale: null };
  const nicoOn = () => active() && settings.nicoDanmaku;
  const nicoVideo = () => document.querySelector('video[data-name="video-content"]') || document.querySelector('video');
  const nicoTime = () => {
    const v = nicoVideo();
    if (nico.stale) { // 動画を移った直後は、前の動画の再生位置がまだ残っている。巻き戻るか 10 秒たつまでは 0 として扱う
      if (!v || v.currentTime < nico.stale.t - 0.5 || Date.now() - nico.stale.at > 10000) nico.stale = null; else return 0;
    }
    return v ? v.currentTime * 1000 : 0;
  };
  function nicoPostBlock() {
    const texts = [];
    if (nicoOn()) {
      for (const [body, sc] of nico.scores) if (!revealed.has(norm(body)) && verdict(sc).hide) texts.push(body);
      for (const body of nico.muted.keys()) if (!revealed.has(norm(body))) texts.push(body);
    }
    const key = texts.join('\u0000');
    if (key === nico.lastBlock) return;
    nico.lastBlock = key;
    window.postMessage({ jev: 'blockset', texts }, location.origin);
    for (const t of texts) countHid(norm(t)); // 止める一覧に入れた数（実際に流れた数ではない）。ほかの道と同じく、整えた文で数える（同じ文は 1 つ）
  }
  function nicoPump() {
    clearTimeout(nico.timer); nico.timer = null;
    if (!nicoOn() || !nico.queue.length || nico.stopped) return;
    if (document.hidden || nico.asked >= NICO.perPage) return;
    const gen = nico.gen, t = nicoTime(), now = Date.now();
    while (nico.busy < NICO.workers) {
      let best = -1;
      for (let i = 0; i < nico.queue.length; i++) {
        const q = nico.queue[i], v = q.vpos;
        if ((q.notBefore || 0) > now) continue;
        if (v >= t - NICO.behind && v <= t + NICO.ahead && (best < 0 || v < nico.queue[best].vpos)) best = i;
      }
      if (best < 0) break;
      const q = nico.queue.splice(best, 1)[0];
      nico.busy++;
      if (!q.tries) nico.asked++;
      ask(q.text, true, nicoKind()).then((r) => {
        if (gen !== nico.gen) return; // 別の動画に移った。数え直し済み
        nico.busy--;
        if (r && r.scores && (r.scores.qv !== curQv(nicoKind()) || !sameNw(r.scores, q.text))) { nico.queue.push(q); nicoPump(); return; } // 経路・攻撃とみなさない語が変わる前に出した答え: 使わず、新しい組で聞き直す
        if (r && r.scores) { for (const b of q.bodies) nico.scores.set(b, r.scores); nicoPostBlock(); nicoPump(); return; }
        nico.queue.push(q);
        if (r && r.fatal) { nico.stopped = true; armDay(); return; } // キーなし・上限。設定か日付が変わるまで聞かない
        q.tries = (q.tries || 0) + 1;
        if (q.tries >= 3) nico.queue.pop(); else q.notBefore = Date.now() + 60000; // その文だけ間を空ける
        nicoPump();
      });
    }
    if (nico.queue.length && !nico.timer) nico.timer = setTimeout(nicoPump, 5000); // 再生が進んだら続きを聞く
  }
  function nicoItems(items) {
    if (!Array.isArray(items)) return;
    const moved = nico.path !== location.pathname, v0 = nicoVideo();
    if (moved) { nico.asked = 0; nico.stale = v0 && v0.currentTime > 2 ? { t: v0.currentTime, at: Date.now() } : null; }
    nico.gen++; nico.scores = new Map(); nico.muted = new Map(); nico.queue = []; nico.busy = 0; nico.stopped = false; nico.path = location.pathname;
    if (!nicoOn()) return; // 入れ直したら refresh() が取り直す
    const byText = new Map();
    for (const it of items.slice(0, 5000)) {
      if (!it || typeof it.body !== 'string' || it.body.length > 300) continue;
      const text = usable(norm(it.body));
      if (!text) continue;
      const v = Number(it.vposMs) || 0;
      const ws = stopOf(text);
      if (ws && ws.mute) { look(text); nico.muted.set(it.body, ws.mute); continue; } // ミュートの語: 聞かずに止める
      if (ws && ws.allow) { look(text); continue; } // 許可する語: 聞かずに流す（止める一覧に入れない）
      const c = scoreCache.get(ckey(text, nicoKind()));
      if (c) { nico.scores.set(it.body, c); continue; }
      const q = byText.get(text);
      if (q) { q.bodies.add(it.body); q.vpos = Math.min(q.vpos, v); } else byText.set(text, { text, bodies: new Set([it.body]), vpos: v });
    }
    nico.queue = [...byText.values()];
    nico.lastBlock = '\u0001'; // 前の動画の集合を必ず置き換える
    nicoPostBlock();
    nicoPump();
  }
  function startNico() {
    if (!site || !site.nico || !isTop) return;
    window.addEventListener('message', (e) => {
      if (e.source !== window || e.origin !== location.origin || !e.data || e.data.jev !== 'comments') return;
      nicoItems(e.data.items);
    });
    document.addEventListener('visibilitychange', nicoPump);
    window.postMessage({ jev: 'hello' }, location.origin);
  }

  // ---- このページで動いているかを、トップの枠が背景に名乗る（アイコンの色とツールチップ・ポップアップの 1 行になる） ----
  // 名乗りの無いタブは灰色のまま。拡張機能の更新で切れたページは名乗れないので、何もしなくても灰色に落ちる。
  function pageState() {
    if (!globalThis.jevConsented(settings)) return 'consent';
    if (!settings.enabled) return 'off';
    if (excluded()) return 'exclude';
    if (!listed() && !settings.generic) return 'unlisted';
    if (site) return 'on'; // 対応サイトの規則がある
    if (hostIsPrivate && !listed()) return 'private';
    if (document.designMode === 'on' || (document.body && document.body.isContentEditable)) return 'edit';
    if (loginPage()) return 'login';
    return 'on';
  }
  let saidState = '';
  let preWait = false;
  function announce(force, back) { // 変わったときだけ送る。パスワード欄は専用の見張りを置かず、判定のついでに調べる（表示は数秒遅れてよい）
    if (!isTop || !booted) return;
    if (document.prerendering) { // 先読みのあいだは名乗らない（いま見えているページの表示を書き換えない）。表に出たときに名乗る
      if (!preWait) { preWait = true; document.addEventListener('prerenderingchange', () => announce(true), { once: true }); }
      return;
    }
    const s = pageState();
    if (s === saidState && !force) return;
    saidState = s;
    if (back) { clearTimeout(tallyTimer); tallyTimer = null; tally.seen = tally.hid = 0; } // 累計を丸ごと渡すので、まだ送っていない分は二重にしない
    send(back ? { type: 'tab', state: s, back: true, seen: total.seen, hid: total.hid } : { type: 'tab', state: s });
  }
  let booted = false;
  if (isTop) {
    window.addEventListener('pageshow', (e) => { if (e.persisted) announce(true, true); }); // 「戻る」で前のページがそのまま戻ったとき（タブ別の表示は Chrome が消している）
    try { chrome.runtime.onMessage.addListener((m, sender, reply) => { if (m && m.type === 'ping') reply({ ok: true, state: booted ? pageState() : '' }); }); } catch {}
  }

  // ---- 共通 ----
  let wasNico = false, muteKey = '', topicNeed = false;
  // 話題の点数が要るか（背景と同じ条件: 話題のどれかが入）
  const needTopics = () => globalThis.jevTopicsOn(settings.topics); // 話題のどれかが入のときだけ（無料枠でも。既定は全部 切なので聞かない）
  // いまの経路の組（自分のキー = q3 / 無料枠 = q2）
  // いまの経路での、行の種類ごとの組（自分のキー = q4・q4n・q4l / 無料枠 = どれも q2）
  const curQv = (kind) => globalThis.jevQvFor(true, kind); // 3.2.0 から、経路によらず同じ組（無料枠も中継が同じ組を聞く）
  let routeQv = '';
  const routeSig = () => [curQv('site'), curQv(nicoKind()), curQv(settings.joke ? 'livej' : 'live')].join(',');
  // 聞き直しに回す（答えが来るまで、今の表示はそのまま）
  function requeue(el, st) {
    st.sent = false;
    const k = ckey(st.text, kindOf(st.opt));
    let set = twins.get(k);
    if (!set) twins.set(k, set = new Set());
    set.add(el); io.observe(el);
  }
  function syncTopics() { // 要るようになったら、話題の点数を持っていない答えを聞き直す（3 問は背景の覚え書きから返る）
    const nt = needTopics(), was = topicNeed;
    topicNeed = nt;
    if (!nt || was) return false;
    scoreCache.clear();
    for (const el of [...scored]) {
      const st = state.get(el);
      if (!st || !st.scores || st.scores.topics || !el.isConnected) continue;
      requeue(el, st);
    }
    return true;
  }
  // 経路が変わったら（キーを入れた・消した）、違う組の点数を持つ要素を聞き直す（1 ページに 2 つの組の点数を混ぜたままにしない）
  function syncRoute() {
    const q = routeSig(), was = routeQv; // 経路・チェック「冗談を表示させやすくする」が変わったか（種類ごとの版は経路で一緒に変わる）
    routeQv = q;
    if (!was || q === was) return false;
    scoreCache.clear();
    for (const el of [...scored]) {
      const st = state.get(el);
      if (!st || !st.scores || st.scores.qv === curQv(kindOf(st.opt)) || !el.isConnected) continue;
      requeue(el, st);
    }
    return true;
  }
  // 攻撃とみなさない語が変わったら、当たりの変わった点数つきの要素を聞き直す（ページの覚え書きも空に。鍵に語が入るので、前の答えは使わない）
  let nwSig = '';
  function syncNw() {
    const sig = JSON.stringify(settings.notAttack || []), was = nwSig;
    nwSig = sig;
    if (sig === was) return false;
    scoreCache.clear();
    for (const el of [...scored]) {
      const st = state.get(el);
      if (!st || !st.scores || sameNw(st.scores, st.text) || !el.isConnected) continue;
      requeue(el, st);
    }
    return true;
  }
  function refresh() {
    prune();
    const routeNew = syncRoute();
    const topicsNew = syncTopics();
    const nwNew = syncNw(); // || の近道で飛ばさない（査読の直し）
    const mk = (settings.mute || []).join('\n') + '\u0000' + (settings.allow || []).join('\n'), muteChanged = mk !== muteKey || topicsNew || routeNew || nwNew;
    if (mk !== muteKey || muteChanged) for (const el of [...scored]) { // ミュート・許可から外した語で止めていた要素は、ふつうの判定へ戻す
      const st = state.get(el);
      if (!st || st.scores) continue;
      const ws = stopOf(st.text) || {};
      if (!((st.mute && !ws.mute) || (st.allow && !ws.allow))) continue; // 止めた理由の語が、もう当たらない（両方に当たればミュートが先なので、許可の要素も見直す）
      st.mute = ''; st.allow = '';
      if (muted(el, st)) continue; // もう一方の語に当たる（ミュートを外したら許可の語に当たる、など）
      const c = scoreCache.get(ckey(st.text, kindOf(st.opt)));
      if (c) { st.scores = c; continue; }
      scored.delete(el); unhide(el);
      requeue(el, st);
    }
    muteKey = mk;
    for (const el of scored) apply(el);
    if (!active()) {
      for (const el of document.querySelectorAll('[data-jevh]')) unhide(el);
    } else {
      rearm(true);
      startSite(); scanSite();
    }
    syncGeneric();
    announce();
    if (due.size) kick();
    if (site && site.nico && isTop) {
      const on = nicoOn();
      if (routeNew) nico.asked = 0; // 経路が変わった: 同じ動画を新しい組で聞き直すので、1 動画の歯止めに前の分を数えない
      if (on && (!wasNico || nico.queue.length || nico.stopped || muteChanged)) window.postMessage({ jev: 'hello' }, location.origin); // 取り直して続きから（経路が変わったときも）
      else nicoPostBlock();
      wasNico = on;
    }
  }

  // たたんだ行のクリックで開く（サイト側のクリック処理には渡さない）
  document.addEventListener('click', (e) => {
    const t = e.composedPath ? e.composedPath()[0] : e.target;
    const el = t instanceof Element && t.closest('[data-jevk], [data-jevh="collapse"]');
    if (!el || el.getAttribute('data-jevh') !== 'collapse') return; // 残してある入れ子の返信の中のクリックはサイトに任せる
    e.preventDefault();
    e.stopImmediatePropagation();
    const st = state.get(el);
    if (st) revealed.add(st.text);
    apply(el);
    // 同じ文を持つ隣の行（カクヨムの本文のかたまり）も一緒に開く
    if (st && el.parentElement) for (const sib of el.parentElement.children) { const s2 = sib !== el && state.get(sib); if (s2 && s2.text === st.text) apply(sib); }
    if (site && site.nico && isTop) nicoPostBlock();
  }, true);

  const merge = (s) => ({ ...DEFAULTS, ...(s || {}), cats: globalThis.jevCats((s || {}).cats), exclude: globalThis.jevExclude(s), sites: globalThis.jevSites(s), threshold: globalThis.jevThreshold(s), mode: globalThis.jevMode(s), mute: globalThis.jevMuteWords((s || {}).mute), allow: globalThis.jevAllowWords((s || {}).allow), notAttack: globalThis.jevNotAttackWords((s || {}).notAttack), topics: globalThis.jevTopicSet((s || {}).topics) });
  // キーは読まない（3.2.0 から、ページ側はキーの有無で何も変えない）
  chrome.storage.local.get(['settings']).then((s) => {
    settings = merge(s.settings);
    if (!site && !hostIsPrivate && document.getElementById('mastodon')) site = { rules: MASTODON }; // Mastodon はホストが無数にあるので画面で見分ける
    wasNico = nicoOn(); muteKey = (settings.mute || []).join('\n') + '\u0000' + (settings.allow || []).join('\n'); topicNeed = needTopics(); routeQv = routeSig(); nwSig = JSON.stringify(settings.notAttack || []);
    startSite(); syncGeneric(); startNico();
    // 札で使う文は、起動の時に 1 回引いて覚えておく（拡張機能を読み込み直したあとの古いタブでは getMessage が投げるため）
    for (const k of ['label_mute', 'label_jev', 'label_topicHide', 'label_topicStrict', 'pluralLocale']) globalThis.jevT(k);
    for (const [qv, q] of Object.entries(globalThis.JEV_QSETS)) for (const k of q.keys) globalThis.jevCatName(qv, k);
    for (const [k] of globalThis.JEV_TOPICS) globalThis.jevTopicLabel(k);
    if (!isTop && !ficBodyNow()) { frameUntil = Date.now() + PT_WAIT; send({ type: 'pagetypeOf' }).then((r) => { if (r && r.kind && !framePt) { framePt = { kind: r.kind, pt: r.pt, ps: null }; syncKinds(); } kick(); }); }
    booted = true; announce(true);
  });
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local') return;
    if (ch.settings) { settings = merge(ch.settings.newValue); refresh(); }
  });
})();
