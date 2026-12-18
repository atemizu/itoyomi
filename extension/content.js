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
  const skipped = (el, r) => (!!r.skip && (!!el.closest(r.skip) || !!el.querySelector(r.skip))) || postAuthorExcluded(el);
  const SITES = [
    { host: /(^|\.)(x|twitter)\.com$/, rules: [
      { post: 'article[data-testid="tweet"]', textFn: (el) => {
        const parts = [];
        for (const t of el.querySelectorAll('[data-testid="tweetText"]')) {
          if (t.closest('[data-testid="quoteTweet"], [data-testid="card.wrapper"]')) continue;
          const innerLink = t.closest('div[role="link"]');
          if (innerLink && el.contains(innerLink)) continue;
          const s = textOf(t);
          if (s) parts.push(s);
        }
        return parts.join('\n');
      } },
      { post: 'article[data-testid="tweet"] [data-testid="quoteTweet"], article[data-testid="tweet"] div[role="link"]:has([data-testid="tweetText"]):not(:has(div[role="link"] [data-testid="tweetText"]))', text: '[data-testid="tweetText"]' },
      { post: 'main article:not([data-testid])', text: 'div[dir="auto"]' }, // ログインしていないときの画面
    ] },
    { host: /(^|\.)bsky\.app$/, rules: [{ post: '[data-testid^="feedItem-by-"], [data-testid^="postThreadItem-by-"]', text: '[data-testid="postText"], div[data-word-wrap="1"]' }] },
    { host: /(^|\.)youtube\.com$/, rules: [
      { post: 'ytd-comment-view-model', text: '#content-text' }, // 動画・ショートのコメントと返信
      { post: 'ytd-backstage-post-thread-renderer', text: 'ytd-backstage-post-renderer #content-text' }, // コミュニティ投稿
      { post: 'yt-live-chat-text-message-renderer', text: '#message', compact: true, live: true }, // ライブチャット（/live_chat の枠の中）。live = 配信のチャット用の問いで聞く（自分のキーの経路だけ）
      // title = 動画のタイトルの規則（判定基準の変更の案 1: 見出しだけの行として、しきい値を上げて見る）
      { post: 'ytd-rich-item-renderer', text: '.ytLockupMetadataViewModelTitle, h3.shortsLockupViewModelHostMetadataTitle, #video-title', title: true },
      { post: 'ytd-watch-next-secondary-results-renderer yt-lockup-view-model', text: '.ytLockupMetadataViewModelTitle', title: true },
      { post: 'ytd-video-renderer, ytd-grid-video-renderer, ytd-playlist-video-renderer, ytd-playlist-panel-video-renderer, ytd-compact-video-renderer', text: '#video-title', title: true },
      { post: 'grid-shelf-view-model .ytGridShelfViewModelGridShelfItem', text: 'h3.shortsLockupViewModelHostMetadataTitle', title: true }, // 検索結果のショート
      { post: 'ytm-comment-renderer', text: 'p.YtmCommentRendererText' }, // m.youtube.com
      { post: 'ytm-video-with-context-renderer', text: 'h3.media-item-headline', title: true },
    ] },
    { host: /^www\.nicovideo\.jp$/, nico: true, rules: [
      { post: 'section:has(> header [aria-label^="コメントリスト"]) div[data-index]', text: 'p[tabindex="0"]', nico: true },
      { post: 'div[data-decoration-video-id][data-anchor-href^="/watch/"]', text: 'a.lc_2, div.lc_1', title: true }, // 動画の一覧のカード（タイトル）
    ] },
    { host: /^live\.nicovideo\.jp$/, rules: [{ post: '.comment-panel [role="row"][data-comment-type]', text: '.comment-text', compact: true, fixedRow: true, live: true }] },
    { host: /^dic\.nicovideo\.jp$/, rules: [{ post: 'dd.st-bbs_resbody', text: '.bbs_resbody_inner' }], generic: true },
    { host: /(^|\.)reddit\.com$/, rules: [
      // headFeed = フィード（ホーム・サブレの一覧・検索・ユーザーのページなど、パスに /comments/ が無いページ）の投稿は見出しとして見る（P-4。ユーザー承認の判定基準の変更）。スレッドの中の投稿とコメントは今のまま
      { post: 'article:has(> shreddit-post), shreddit-post:not(article > shreddit-post)', text: 'shreddit-post > [slot="title"], [id^="t3_"][id$="-post-rtjson-content"]', headFeed: true },
      // コメントの本文の箱は、コメントの要素の何段か下にある（直下とは限らない）。返信は本文の箱の外（兄弟の側）なので巻き込まない
      { post: 'shreddit-comment [slot="comment"], shreddit-comment-lite [slot="comment"]', self: true },
      { post: 'div.thing.link', text: 'a.title, .expando .usertext-body .md', headFeed: true }, // old.reddit.com（headFeed は上と同じ）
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
  const localHost = (h) => !h.includes('.') || /^[\d.]+$/.test(h) || h.startsWith('[') || /\.(local|internal|lan|home|corp|test|localhost)$/.test(h);
  function privateHost(h) {
    if (localHost(h)) return true;
    const L = h.split('.'), n = L.length;
    const drop = n >= 3 && L[n - 1].length === 2 && /^(co|com|ne|or|ac|go|gr|ed|lg|net|org|gov|edu)$/.test(L[n - 2]) ? 3 : 2;
    const sub = L.slice(0, Math.max(0, n - drop)), reg = L[Math.max(0, n - drop)] || '';
    const WORD = /^(id|my|pay|payments|card|auth|sso|mail|webmail|portal|console|admin|account|accounts|myaccount|login|signin|secure|member|members|mypage|chat|messages|messenger|ib|direct|netbank|bank|wallet|vpn|intra|intranet|passwords)$/;
    const PART = /^(bank|login|signin|webmail|netbk|intranet|mypage|secure|card|sec)$/;
    if (sub.some((l) => WORD.test(l) || l.split('-').some((p) => PART.test(p)))) return true;
    return /bank|ginko|shinkin|netbk|securities|kabu|-sec$|-card$/.test(reg);
  }
  const hostIsLocal = localHost(host) || localHost(topHost);
  const hostIsPrivate = privateHost(host) || privateHost(topHost);
  // N-16: 拡張機能の更新・再読み込みでコンテキストが切れたら、古いタブの見張りとタイマーを止める
  function isExtAlive() {
    try { if (chrome.runtime && chrome.runtime.id) return true; } catch {}
    if (watcher) { watcher.stop(); watcher = null; }
    if (siteObserver) { siteObserver.disconnect(); siteObserver = null; }
    if (markObs) { markObs.disconnect(); markObs = null; }
    clearTimeout(siteTimer); clearTimeout(retryTimer); clearTimeout(pauseTimer); clearTimeout(reviveTimer);
    return false;
  }

  // 基本の問いの組は点数の束の札 qv で決まる（q2 = 無料枠の今の 3 問 / q3 = 自分のキーの新しい 3 問。鍵と名前は defaults.js の JEV_QSETS）
  const DEFAULTS = { ytClickbait: false, enabled: true, consent: false, threshold: globalThis.JEV_THRESHOLD, mode: globalThis.JEV_MODE, cats: globalThis.jevCats(), generic: false, nicoDanmaku: true, mute: [], allow: [], notAttack: [], topics: globalThis.jevTopicSet(), exclude: globalThis.JEV_DEFAULT_EXCLUDE, excludeAccounts: [], excludeAccountNames: {}, sites: globalThis.JEV_DEFAULT_SITES };
  const isYt = /(^|\.)youtube\.com$/.test(host);
  function ytVidOf(el) {
    if (!isYt || !el || !el.querySelectorAll) return '';
    for (const a of el.querySelectorAll('a[href]')) {
      const href = a.getAttribute('href') || '';
      const m = /[?&]v=([A-Za-z0-9_-]{11})(?:[&#]|$)/.exec(href) || /\/shorts\/([A-Za-z0-9_-]{11})(?:[/?#]|$)/.exec(href);
      if (m) return m[1];
    }
    for (const img of el.querySelectorAll('img[src]')) {
      const src = img.getAttribute('src') || '';
      const m = /\/vi(?:_webp)?\/([A-Za-z0-9_-]{11})\//.exec(src);
      if (m) return m[1];
    }
    return '';
  }
  const clickbaitHit = (st) => !!(settings.ytClickbait && isYt && st && st.opt && st.opt.title && globalThis.jevYtClickbaitHit(st.full || st.text, settings.ytClickbait, settings.threshold) && !nwOf(st.full || st.text).length);
  const LOCAL_SPAM_RE = [
    /(?:プロフ(?:ィール)?|固定(?:ツイ|ポスト)|bio).{0,25}(?:LINE|ライン|リンクから|URLから|副業|稼(?:げ|ぐ|ぎ)|現金配布|PayPay配布|無料配布)/i,
    /(?:LINE|ライン)(?:登録|追加|誘導|ID|＠|@).{0,25}(?:プロフ|固定|リンク|URL|無料|副業|稼|配布|プレゼント)/i,
    /(?:現金|PayPay|アマギフ|ギフト)(?:配布|プレゼント).{0,20}(?:フォロー|RT|リポスト|リプ|プロフ|LINE)/i,
  ];
  function localSpamText(raw) {
    const s = String(raw || '');
    if (!s) return false;
    if ((s.match(/(?:^|\s)@[A-Za-z0-9_.-]{2,}/g) || []).length >= 6) return true;
    if (/(?:[\p{Extended_Pictographic}\u203C\u2049\u2600-\u27BF]\uFE0F?\s*){15,}/u.test(s)) return true;
    if (/([^\p{L}\p{N}\s\-_=~ー〜・.。…─━＝])\1{14,}/u.test(s)) return true;
    if (LOCAL_SPAM_RE.some((re) => re.test(s))) return true;
    return false;
  }
  const localSpamHit = (st) => !!(st && localSpamText(st.full || st.text) && !nwOf(st.full || st.text).length);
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
  const gated = new Set(); // P-1: コメント欄らしい場所の外なので送らずに止めている汎用検出の要素（ページの種類が掲示板と分かったら送る番に戻す）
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
  const SHORT_LATIN_OK = /^(?:kys|die|fag|jew|nig|jap)$/i;
  // 攻撃語を含み得ない純粋な定型あいさつ・拍手・祝福（完全一致のみ。ミュート語・煽りタイトルは usable より先に照合されるため影響しない）
  const BENIGN_FAST_PASS = /^(?:うぽつ(?:です|ー|〜)?|つぽつ(?:です|ー|〜)?|upotu|くコ[：:]ミ|おつ(?:かれ(?:さま|様)?(?:でした|です)?)?|ここすき|初見(?:です)?|待機|わか[るっ]|かわ(?:いい|いー|よ)|かっこ(?:いい|いー)|すご[いー]|ありがと(?:う(?:ございます)?)?|おめでとう(?:ございます)?|8{3,}|草+|w+|gg|gj|nice|cute|thanks?|thx|lol|lmao|祝.{0,12}(?:周年|記念|達成|再生))[\s!！?？。、,.・♪♫♥♡❤✨🌸🎉👏]*$/i;
  function usable(text) {
    // 宛先として数えないのは「@」のあとの半角英数字と _ . - の並び（Mastodon の @user@host も）だけ。「@お前みたいな…」「@alice、ありがとう」の本文は数える
    const body = text.replace(/(^|\s)@[A-Za-z0-9_.-]+(?:@[A-Za-z0-9.-]+)?/gu, ' ');
    const nfkcBody = body.normalize('NFKC').trim();
    if (BENIGN_FAST_PASS.test(nfkcBody)) return '';
    const letters = nfkcBody.replace(/[^\p{L}\p{N}]/gu, ''); // 字を数える前に NFKC（generic.js と同じ数え方）
    const cjk = CJK.test(letters);
    if (!(!cjk && SHORT_LATIN_OK.test(letters)) && (letters.length < (cjk ? 2 : 4) || new Set(letters).size < (cjk ? 2 : 3))) return '';
    if (text.length >= 40 && letters.length < (cjk ? 8 : 15)) { // 長いのに字がまばら = アスキーアート。十分な本文文字数がある場合は装飾付き暴言を逃さないよう足切りしない
      const dense = body.replace(/[\s\p{Extended_Pictographic}\uFE0F\u200D]/gu, '').replace(/([^\p{L}\p{N}\p{M}])\1+/gu, '$1'); // 同じ記号の連続は 1 字に詰めてから数える（「！」30 個の水増しで足切りに当てさせない）
      if (dense.length && body.replace(/[^\p{L}\p{N}\p{M}]/gu, '').length / dense.length < 0.5) return '';
    }
    let t = text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) : text;
    if (t.toWellFormed) t = t.toWellFormed(); // 絵文字の途中で切れた半端な符号を残さない
    return t;
  }

  const hostMatch = (h, x) => x && (h === x || h.endsWith('.' + x));
  function ytAccountFromHref(href) {
    if (!href || typeof href !== 'string') return null;
    try {
      const u = new URL(href, 'https://www.youtube.com');
      return globalThis.jevAccountFromUrl && globalThis.jevAccountFromUrl(u.href);
    } catch { return null; }
  }
  function ytCleanText(el) {
    return el ? String(el.textContent || '').replace(/\s+/g, ' ').trim() : '';
  }
  function ytCollectKeysFromSelectors(root, sels) {
    const keys = [];
    let label = '', name = '';
    if (!root || !root.querySelectorAll) return { keys, label, name };
    for (const sel of sels) {
      for (const a of root.querySelectorAll(sel)) {
        const acc = ytAccountFromHref(a.getAttribute('href') || a.href || '');
        if (!acc) continue;
        if (!keys.includes(acc.key)) keys.push(acc.key);
        if (!label) label = acc.label;
        const t = ytCleanText(a);
        if (!name && t && !/^[@/]/.test(t) && t.length <= 80) name = t;
      }
    }
    return { keys, label, name };
  }
  // ニコニコ動画・ニコ生視聴ページの投稿者／放送者・チャンネルを抽出
  const isNicoWatch = () => (host === 'www.nicovideo.jp' || host === 'live.nicovideo.jp') && /^\/watch\//.test(location.pathname || '');
  function nicoWatchAccount() {
    const selectors = host === 'live.nicovideo.jp'
      ? [
          '[class*="program-provider"] a[href*="/user/"]',
          '[class*="program-provider"] a[href*="ch.nicovideo.jp/"]',
          '[class*="program-provider"] a[href*="com.nicovideo.jp/community/"]',
          '[class*="provider"] a[href*="/user/"]',
          '[class*="provider"] a[href*="ch.nicovideo.jp/"]',
          '[class*="provider"] a[href*="com.nicovideo.jp/community/"]',
          'header a[href*="/user/"]',
          'main a[href*="/user/"]',
          'main a[href*="ch.nicovideo.jp/"]',
          'main a[href*="com.nicovideo.jp/community/"]',
        ]
      : [
          '[data-anchor-area="video_information"] a[href*="/user/"]',
          '[data-anchor-area="video_information"] a[href*="ch.nicovideo.jp/"]',
          '[data-anchor-area="video_information"] a[href*="/channel/"]',
          '[class*="VideoOwner"] a[href*="/user/"]',
          '[class*="Channel"] a[href*="ch.nicovideo.jp/"]',
          'main a[href*="/user/"]',
          'main a[href*="ch.nicovideo.jp/"]',
          'main a[href*="com.nicovideo.jp/community/"]',
        ];
    for (const sel of selectors) {
      const a = document.querySelector(sel);
      if (!a) continue;
      const href = a.getAttribute('href') || '';
      let abs = '';
      try { abs = new URL(href, location.origin).href; } catch { continue; }
      const acc = globalThis.jevAccountFromUrl && globalThis.jevAccountFromUrl(abs);
      if (!acc) continue;
      const nm = ytCleanText(a);
      const label = nm && nm.length <= 60 ? nm : acc.label;
      return { key: acc.key, keys: [acc.key], label, name: label, host: acc.host, isChannel: false };
    }
    return null;
  }
  // 現在のページのアカウント/チャンネル情報（ポップアップの「〇〇 では使わない」用）
  function currentPageAccount() {
    const urlAcc = globalThis.jevAccountFromUrl && globalThis.jevAccountFromUrl(location.href);
    if (isNicoWatch()) return nicoWatchAccount();
    if (/(^|\.)(x|twitter)\.com$/.test(host)) {
      if (urlAcc) return urlAcc;
      const sm = /^\/([A-Za-z0-9_]{1,15})\/status\/\d+/i.exec(location.pathname || '');
      if (sm) return { key: `x.com/@${sm[1].toLowerCase()}`, label: `@${sm[1]}`, host: 'x.com', handle: sm[1].toLowerCase() };
      return null;
    }
    if (!isYt) return urlAcc;
    const p = location.pathname || '';
    // 1. YouTube チャンネルページ（/@... /channel/UC... /c/... /user/...）
    if (urlAcc) {
      const keys = [urlAcc.key];
      let name = '';
      const canon = document.querySelector('link[rel="canonical"]');
      const ca = canon && ytAccountFromHref(canon.getAttribute('href') || '');
      if (ca && !keys.includes(ca.key)) keys.push(ca.key);
      const metaId = document.querySelector('meta[itemprop="identifier"]');
      if (metaId && metaId.content) {
        const k = `youtube.com/channel/${String(metaId.content).trim().toLowerCase()}`;
        if (!keys.includes(k)) keys.push(k);
      }
      for (const sel of ['yt-page-header-view-model h1', '#channel-header #channel-name #text', 'ytd-channel-name #text']) {
        const t = ytCleanText(document.querySelector(sel));
        if (t && t.length <= 80) { name = t; break; }
      }
      const hdr = ytCollectKeysFromSelectors(document, ['yt-page-header-view-model a[href^="/@"]', 'yt-page-header-view-model a[href^="/channel/"]', '#channel-header a[href^="/@"]', '#channel-header a[href^="/channel/"]']);
      for (const k of hdr.keys) if (!keys.includes(k)) keys.push(k);
      const displayLabel = name && name !== urlAcc.label ? `${name} (${urlAcc.label})` : (name || urlAcc.label);
      return { key: keys[0], keys, label: displayLabel, name: name || urlAcc.label, host: 'youtube.com', isChannel: true };
    }
    // 2. YouTube 動画・ライブ視聴ページ（/watch, /live/）
    if (/^\/(?:watch|live\/)/.test(p)) {
      const got = ytCollectKeysFromSelectors(document, [
        'ytd-watch-metadata #owner ytd-channel-name a[href]',
        'ytd-video-owner-renderer a[href^="/@"]',
        'ytd-video-owner-renderer a[href^="/channel/"]',
        'ytd-video-owner-renderer a[href^="/c/"]',
        'ytd-video-owner-renderer a[href^="/user/"]',
        '#owner a[href^="/@"]',
        '#owner a[href^="/channel/"]',
        '.slim-owner-icon-and-title[href]',
      ]);
      if (!got.keys.length) return null;
      let name = got.name;
      if (!name) {
        for (const sel of ['ytd-watch-metadata #owner ytd-channel-name #text', 'ytd-video-owner-renderer #channel-name #text', '.slim-owner-channel-name']) {
          const t = ytCleanText(document.querySelector(sel));
          if (t && t.length <= 80) { name = t; break; }
        }
      }
      const displayLabel = name && name !== got.label ? `${name} (${got.label})` : (name || got.label);
      return { key: got.keys[0], keys: got.keys, label: displayLabel, name: name || got.label, host: 'youtube.com', isChannel: true };
    }
    // 3. YouTube ショート視聴ページ（/shorts/）
    if (/^\/shorts\//.test(p)) {
      const reel = document.querySelector('ytd-reel-video-renderer[is-active], reel-video-renderer[is-active]') || document;
      const got = ytCollectKeysFromSelectors(reel, [
        'ytd-channel-name a[href]',
        'yt-reel-channel-bar-view-model a[href^="/@"]',
        'yt-reel-channel-bar-view-model a[href^="/channel/"]',
        'a[href^="/@"]',
        'a[href^="/channel/"]',
      ]);
      if (!got.keys.length) return null;
      const name = got.name || ytCleanText(reel.querySelector('ytd-channel-name #text, yt-reel-channel-bar-view-model a'));
      const displayLabel = name && name !== got.label ? `${name} (${got.label})` : (name || got.label);
      return { key: got.keys[0], keys: got.keys, label: displayLabel, name: name || got.label, host: 'youtube.com', isChannel: true };
    }
    return null;
  }
  const accountExcluded = () => {
    const list = settings.excludeAccounts || [];
    if (!list.length) return false;
    if (isNicoWatch()) {
      const cur = currentPageAccount();
      if (cur && (cur.keys || [cur.key]).some((k) => list.includes(k))) return true;
      return false;
    }
    const urlAcc = globalThis.jevAccountFromUrl && globalThis.jevAccountFromUrl(location.href);
    if (!urlAcc) return false; // YouTube 視聴ページ（/watch, /shorts）自体は丸ごと無効化せず、他人の荒らしコメントは通常通り判定する
    if (list.includes(urlAcc.key)) return true;
    if (isYt) {
      const cur = currentPageAccount();
      if (cur && Array.isArray(cur.keys) && cur.keys.some((k) => list.includes(k))) return true;
    }
    return false;
  };
  let excludedNamesCache = null;
  function excludedChannelNames() {
    if (excludedNamesCache && excludedNamesCache.s === settings) return excludedNamesCache.set;
    const set = new Set();
    const list = settings.excludeAccounts || [], names = settings.excludeAccountNames || {};
    for (const k of list) {
      const n = typeof names[k] === 'string' ? names[k].trim() : '';
      if (n) set.add(n);
    }
    excludedNamesCache = { s: settings, set };
    return set;
  }
  const YT_COMMENT_SEL = 'ytd-comment-view-model, ytm-comment-renderer, ytd-backstage-post-thread-renderer, yt-live-chat-text-message-renderer';
  const postAuthorExcluded = (el) => {
    const list = settings.excludeAccounts;
    if (!list || !list.length || !el || !el.querySelector) return false;
    if (/(^|\.)(x|twitter)\.com$/.test(host)) {
      const isTweet = !!(el.matches && el.matches('article[data-testid="tweet"]'));
      const inInnerQuote = (node) => {
        if (!isTweet) return false;
        const inner = node.closest('[data-testid="quoteTweet"], div[role="link"]');
        return !!(inner && inner !== el && el.contains(inner));
      };
      const links = el.querySelectorAll('[data-testid="User-Name"] a[href^="/"]');
      let foundOtherHandle = false;
      for (const a of links) {
        if (inInnerQuote(a)) continue;
        const m = /^\/([A-Za-z0-9_]{1,15})(?:\/|\?|$)/.exec(a.getAttribute('href') || '');
        if (m) {
          foundOtherHandle = true;
          if (list.includes(`x.com/@${m[1].toLowerCase()}`)) return true;
        }
      }
      // 引用ポスト枠内など <a> が無く @handle テキストのみの場合にも対応
      for (const u of el.querySelectorAll('[data-testid="User-Name"]')) {
        if (inInnerQuote(u)) continue;
        const hm = /@([A-Za-z0-9_]{1,15})/.exec(u.textContent || '');
        if (hm) {
          foundOtherHandle = true;
          if (list.includes(`x.com/@${hm[1].toLowerCase()}`)) return true;
        }
      }
      // 全ツイートに付く UserAvatar-Container-<handle> からのフォールバック照合
      for (const av of el.querySelectorAll('[data-testid^="UserAvatar-Container-"]')) {
        if (inInnerQuote(av)) continue;
        const h = (av.getAttribute('data-testid') || '').slice('UserAvatar-Container-'.length).trim();
        if (/^[A-Za-z0-9_]{1,15}$/.test(h)) {
          foundOtherHandle = true;
          if (list.includes(`x.com/@${h.toLowerCase()}`)) return true;
        }
      }
      // 個別ポストページ（/<handle>/status/<id>）の主ポスト用 URL フォールバック
      const sm = /^\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/i.exec(location.pathname || '');
      if (sm && list.includes(`x.com/@${sm[1].toLowerCase()}`) && isTweet) {
        const statusRe = new RegExp(`/${sm[2]}(?:\\/|\\?|$)`);
        let hasMainStatusLink = false;
        for (const a of el.querySelectorAll('a[href*="/status/"]')) {
          if (inInnerQuote(a)) continue;
          if (statusRe.test(a.getAttribute('href') || '')) { hasMainStatusLink = true; break; }
        }
        if (hasMainStatusLink || !foundOtherHandle) return true;
      }
    } else if (/(^|\.)bsky\.app$/.test(host)) {
      const a = el.querySelector('a[href^="/profile/"]');
      const m = a && /^\/profile\/([^/?#]+)/.exec(a.getAttribute('href') || '');
      if (m && list.includes(`bsky.app/@${decodeURIComponent(m[1]).toLowerCase()}`)) return true;
    } else if (/(^|\.)threads\.(net|com)$/.test(host)) {
      const a = el.querySelector('a[href^="/@"]');
      const m = a && /^\/@([A-Za-z0-9_.]{1,30})/.exec(a.getAttribute('href') || '');
      if (m && list.includes(`threads.net/@${m[1].toLowerCase()}`)) return true;
    } else if (/(^|\.)reddit\.com$/.test(host)) {
      const links = el.querySelectorAll('a[href*="/user/"], a[href*="/u/"]');
      for (const a of links) {
        const m = /\/(?:user|u)\/([A-Za-z0-9_-]{1,30})(?:\/|$|\?)/.exec(a.getAttribute('href') || '');
        if (m && list.includes(`reddit.com/u/${m[1].toLowerCase()}`)) return true;
      }
    } else if (/(^|\.)nicovideo\.jp$/.test(host)) {
      const links = el.querySelectorAll('a[href*="/user/"], a[href*="ch.nicovideo.jp/"], a[href*="com.nicovideo.jp/community/"]');
      for (const a of links) {
        let abs = '';
        try { abs = new URL(a.getAttribute('href') || '', location.origin).href; } catch { continue; }
        const acc = globalThis.jevAccountFromUrl && globalThis.jevAccountFromUrl(abs);
        if (acc && list.includes(acc.key)) return true;
      }
      const names = excludedChannelNames();
      if (names.size) {
        for (const a of links) {
          const t = ytCleanText(a);
          if (t && names.has(t)) return true;
        }
      }
    } else if (host === 'news.ycombinator.com') {
      const a = el.querySelector('a.hnuser[href^="user?id="]');
      const m = a && /^user\?id=([A-Za-z0-9_-]{1,30})/.exec(a.getAttribute('href') || '');
      if (m && list.includes(`news.ycombinator.com/user/${m[1].toLowerCase()}`)) return true;
    } else if (isYt) {
      // 1. コメント・コミュニティ投稿・チャット系：本文中のメンション誤認を防ぐため投稿者ヘッダー領域のみ照合
      if (el.matches && el.matches(YT_COMMENT_SEL)) {
        const hdrLinks = el.querySelectorAll('#header-author a[href], #author-thumbnail a[href], #author-text[href], ytd-author-comment-badge-renderer a[href], #header a[href]');
        for (const a of hdrLinks) {
          const acc = ytAccountFromHref(a.getAttribute('href') || '');
          if (acc && list.includes(acc.key)) return true;
        }
        if (el.querySelector('ytd-author-comment-badge-renderer')) {
          const owner = currentPageAccount();
          if (owner && (owner.keys || [owner.key]).some((k) => list.includes(k))) return true;
        }
        const names = excludedChannelNames();
        if (names.size) {
          const an = ytCleanText(el.querySelector('#author-text, #author-name, ytd-author-comment-badge-renderer #text'));
          if (an && names.has(an)) return true;
        }
        return false;
      }
      // 2. 動画・ショートカード系：チャンネルリンク照合 → リンク無し関連動画カードは表示名フォールバック
      const cardLinks = el.querySelectorAll('a[href^="/@"], a[href^="/channel/"], a[href^="/c/"], a[href^="/user/"], a[href*="youtube.com/@"], a[href*="youtube.com/channel/"]');
      for (const a of cardLinks) {
        const acc = ytAccountFromHref(a.getAttribute('href') || '');
        if (acc && list.includes(acc.key)) return true;
      }
      const names = excludedChannelNames();
      if (names.size) {
        for (const sel of ['ytd-channel-name #text', '.ytContentMetadataViewModelMetadataRow:first-child span.yt-core-attributed-string', '#byline', '.ytm-badge-and-byline-item-byline']) {
          const t = ytCleanText(el.querySelector(sel));
          if (t && names.has(t)) return true;
        }
      }
    } else {
      // Mastodon / Misskey / Fediverse 等の汎用 /@<user> 著者リンク照合
      const a = el.querySelector('.status__display-name[href*="/@"], a.status__display-name[href], a[href*="/@"]');
      if (a) {
        let abs = '';
        try { abs = new URL(a.getAttribute('href') || '', location.origin).href; } catch {}
        const acc = abs && globalThis.jevAccountFromUrl && globalThis.jevAccountFromUrl(abs);
        if (acc && list.includes(acc.key)) return true;
      }
    }
    return false;
  };
  const privateArea = () => {
    const p = location.pathname || '';
    if (/(^|\.)(x|twitter)\.com$/.test(host) && /^\/messages(?:\/|$)/.test(p)) return true;
    if (/(^|\.)bsky\.app$/.test(host) && /^\/messages(?:\/|$)/.test(p)) return true;
    if (host === 'chat.reddit.com' || host === 'studio.youtube.com') return true;
    return false;
  };
  const excluded = () => (settings.exclude || []).some((x) => hostMatch(host, x) || hostMatch(topHost, x)) || accountExcluded() || privateArea();
  // 「使うサイト」に入っているか（枠の中は、枠か親のどちらかが入っていればよい）
  const listed = () => (settings.sites || []).some((x) => hostMatch(host, x) || hostMatch(topHost, x));
  // 対応サイト（規則があるか、作品の本文の規則のホスト）か。判定範囲の既定（ユーザー承認済み）は、対応サイトと使うサイトだけ。全ページ（generic）は本人が選んだときだけ
  const supported = () => !!site || FIC_BODY.some((f) => f.host.test(host));
  const active = () => settings.enabled && globalThis.jevConsented(settings) && !excluded() && (listed() || settings.generic || supported());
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
  // 設定・セキュリティの画面らしいページ（パスの区切りのどれかが下の語）では、汎用検出を止める（回復コード・発行したキーなどを、表示するだけの画面で拾わない）。対応サイトの規則は今どおり。
  // 本文のページの区切りにもよく出る語（security・tokens・billing・password・recovery など。/wiki/Security・/tags/password・/forums/recovery/）は入れず、秘密の画面に特有の語にする。
  // 「#/settings/…」のようにハッシュで画面を切り替えるアプリ（Bitwarden など）は、ハッシュの中のパスも見る
  const SECRET_SEG = /^(?:settings|user[-_]settings|account[-_]settings|2fa|mfa|totp|two[-_]?factor(?:[-_]auth(?:entication)?)?|(?:recovery|backup)[-_]codes?|(?:personal[-_])?access[-_]tokens?|api[-_]?keys?|api[-_]tokens?|security[-_]credentials|security[-_]keys|webauthn|passkeys?)$/i;
  // 直前の区切りがタグ・話題・記事・板の一覧を表すとき（/tags/passkeys・/wiki/TOTP・/questions/tagged/api-key・/r/2fa）は、本文のページなので止めない
  const LIST_SEG = /^(?:tags?|tagged|topics?|wiki|c|r|t|forums?|category|categories|hashtags?|search)$/i;
  const routeOf = (l) => [l.pathname, l.hash.startsWith('#/') ? l.hash.slice(1).split('?')[0] : ''];
  const secretPath = () => {
    const ps = routeOf(location);
    if (!isTop && sameOriginAsTop) { try { ps.push(...routeOf(window.top.location)); } catch {} }
    return ps.some((p) => p && p.split('/').some((x, i, a) => SECRET_SEG.test(x) && !(i > 0 && LIST_SEG.test(a[i - 1]))));
  };
  const genericOk = () => genericStatic() && !loginPage() && !secretPath();
  const allowed = (st) => (st.opt.generic ? genericOk() : active());

  // 隠すかの決まりは defaults.js の jevVerdict の 1 か所（ふつうの決まり → 包み紙 → 話題の行。ポップアップの「文で試す」も同じ）
  // 見出しだけの行か（対応サイトの動画のタイトルの規則・汎用検出の見出しとリンクだけの行）。判定基準の変更（案 1）で、しきい値を上げて見る
  // P-4: headFeed の規則（Reddit の投稿）は、そのときのページのパスに /comments/ が無いときだけ見出し（SPA で一覧とスレッドを行き来したら、scanSite が出し直す）
  const feedPage = () => !/\/comments\//.test(location.pathname);
  const headOf = (st) => !!(st && st.opt && (st.opt.title || st.opt.head || (st.opt.headFeed && feedPage())));
  const MEDIA_SEL = '[data-testid="tweetPhoto"], [data-testid="videoPlayer"], [data-testid="videoComponent"], [data-testid="card.layoutLarge.media"], img[src*="pbs.twimg.com/media"], img[src*="cdn.bsky.app/img/feed_"], video, picture, .media-gallery, shreddit-media-lightbox-listener, gallery-carousel, shreddit-player';
  const AVATAR_SEL = '[data-testid="Tweet-User-Avatar"], [data-testid^="UserAvatar-Container-"], .avatar, .emoji, .custom-emoji';
  const ownMedia = (el, n) => {
    if (!n || !el.contains(n)) return false;
    if (postSel) {
      const c = n.closest(postSel);
      if (c && c !== el) return false; // 入れ子の別投稿のメディアは除外
    }
    // X の引用ツイート内のメディアを自分の添付とみなさない（引用RTスパムの誤保護を防ぐ）
    for (let p = n.parentElement; p && p !== el; p = p.parentElement) {
      if (p.matches('[data-testid="quoteTweet"], [data-testid="card.wrapper"]')) return false;
      if (p.getAttribute('role') === 'link' && p.querySelector('[data-testid="tweetText"]')) return false;
    }
    return true;
  };
  const hasMediaAttachment = (el) => {
    if (!el || !el.querySelectorAll) return false;
    for (const m of el.querySelectorAll(MEDIA_SEL)) if (ownMedia(el, m)) return true;
    for (const img of el.querySelectorAll('img')) {
      if (!ownMedia(el, img) || img.closest(AVATAR_SEL)) continue;
      if (!img.complete) return true; // lazy-load 等で未デコードの添付画像は誤非表示を防ぐため保護側に倒す
      if ((img.naturalWidth || img.width || 0) >= 160 && (img.naturalHeight || img.height || 0) >= 120) return true;
    }
    return false;
  };
  const verdict = (scores, head = false, st = null, _el = null) => {
    const isYtTitle = !!(settings.ytClickbait && isYt && st && st.opt && st.opt.title);
    return globalThis.jevYtTitleVerdict(scores, scores && scores.topics, settings, pagePt(), head, isYtTitle);
  };
  // 目隠しの札の文は鍵から（ページの言語でなく、ブラウザの言語）。日本語は今の並びのまま
  // ミュートの語と許可する語。許可する語が入っている文は AI の判定（3 問・話題・荒らし）では隠さない。ミュートの語には勝たない（ミュートが先）
  // 当たりは defaults.js の jevWordStop の 1 か所（ポップアップの「文で試す」も同じ）。語の小文字の写しは、設定が変わったときに 1 回だけ作る
  let wordL = null;
  const stopOf = (text) => {
    if (!wordL || wordL.s !== settings) wordL = { s: settings, m: globalThis.jevWordList(settings.mute), a: globalThis.jevWordList(settings.allow) };
    return globalThis.jevWordStop(text, wordL.m, wordL.a);
  };
  const muteHit = (text) => { const w = stopOf(text); return (w && w.mute) || ''; };
  // 要素の文の名札（隠した・開いた・調べたの数え方に使う）。足切りに当たってミュートの照合のためだけに追っている要素は、切る前の全文（st.full）
  const idOf = (st) => st.text || st.full || '';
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
    if (el.hasAttribute('data-jevh')) { G.unhide(el); el.removeAttribute('data-jevc'); nicoLivePostBlock(); }
  }
  // remove_keep（返信がある親はたたむ）用: 表示中の返信（または未展開の返信）があるか判定
  function hasVisibleReplies(el, st) {
    if (el.localName === 'ytd-comment-view-model' && !el.closest('#replies')) {
      const tr = el.closest('ytd-comment-thread-renderer');
      if (!tr) return false;
      const loaded = tr.querySelectorAll('#replies ytd-comment-view-model');
      if (loaded.length) return [...loaded].some((r) => r.getAttribute('data-jevh') !== 'remove');
      return !!tr.querySelector('#replies #more-replies:not([hidden]), #replies ytd-button-renderer#more-replies:not([hidden])');
    }
    const sc = el.closest && el.closest('shreddit-comment');
    if (sc && el.getAttribute('slot') === 'comment') {
      const kids = [...sc.querySelectorAll(':scope > shreddit-comment, :scope > [slot^="children"] shreddit-comment')];
      return kids.some((k) => { const c = k.querySelector(':scope > [slot="comment"]'); return !c || c.getAttribute('data-jevh') !== 'remove'; });
    }
    if (st && st.opt && st.opt.generic) return G.hasNested(el);
    return false;
  }
  // remove_keep で返信が非表示になったとき、親コメントも非表示へ切り替えられるか再確認
  function syncParentCollapse(el) {
    if (settings.mode !== 'remove_keep') return;
    let parent = null;
    if (el.localName === 'ytd-comment-view-model' && el.closest('#replies')) {
      const tr = el.closest('ytd-comment-thread-renderer');
      parent = tr && tr.querySelector('#comment-container > ytd-comment-view-model[data-jevh="collapse"]');
    } else if (el.getAttribute('slot') === 'comment') {
      const sc = el.closest('shreddit-comment');
      const psc = sc && sc.parentElement && sc.parentElement.closest('shreddit-comment');
      parent = psc && psc.querySelector(':scope > [slot="comment"][data-jevh="collapse"]');
    } else if (el.parentElement) {
      parent = el.parentElement.closest('[data-jevh="collapse"]');
    }
    if (parent && parent !== el && state.get(parent)) apply(parent);
  }
  function apply(el) {
    const st = state.get(el);
    if (postAuthorExcluded(el)) { unhide(el); return; }
    const ok = st && allowed(st) && !revealed.has(idOf(st));
    // ミュートの語（自分で登録）が入っていれば、jev の点数に関係なく隠す（語は切る前の全文に当てる）
    const ws = ok ? stopOf(st.full || st.text) : null;
    const cb = ok && !(ws && (ws.mute || ws.allow)) && clickbaitHit(st);
    const sp = ok && !(ws && (ws.mute || ws.allow)) && !cb && localSpamHit(st);
    const v = ws && ws.mute ? { hide: true, mute: true } : ws && ws.allow ? null : cb ? { hide: true, clickbait: true } : sp ? { hide: true, spam: true } : ok && st.scores ? verdict(st.scores, headOf(st), st, el) : null;
    if (!v || !v.hide) { unhide(el); return; }
    // 隠し方: 2 択（remove_keep: 消す・際どいものや返信がある親はたたむ / collapse: すべて 1 行にたたむ）。際どいもの（v.edge）と fixedRow は常にたたむ
    const wantRemove = (settings.mode === 'remove' || settings.mode === 'remove_keep') && !st.opt.fixedRow && !v.edge;
    const mode = wantRemove && !(settings.mode === 'remove_keep' && hasVisibleReplies(el, st)) ? 'remove' : 'collapse';
    const label = v.mute ? globalThis.jevT('label_mute') : v.clickbait ? globalThis.jevT('label_clickbait') : v.spam ? (globalThis.jevT('label_localSpam') || 'スパム') : labelOf(v);
    if (!label) return; // 文が引けない（拡張機能を読み込み直したあとの古いタブ）: 今の札のまま、付け替えない
    if (el.getAttribute('data-jevh') !== mode || el.getAttribute('data-jevh-label') !== label) {
      if (st.opt.compact) el.setAttribute('data-jevc', '');
      G.hide(el, label, mode, !!st.opt.generic);
      if (mode === 'remove') syncParentCollapse(el);
      nicoLivePostBlock();
    }
    countHid(idOf(st));
  }


  const incognito = !!(chrome.extension && chrome.extension.inIncognitoContext); // シークレットの窓では、ページの種類（URL と題）を聞かない
  // 送る URL: オリジンとパスだけ。クエリ（名前も値も）と # より後ろは落とす（招待・確認のキーやメールアドレスをページの種類の依頼で送らない）。
  // ページを見分けるのは、下の ptUrl（完全な URL。手元の覚え書きの鍵にだけ使う）
  let urlMemo = ['', ''];
  const pageUrl = () => {
    const href = location.href;
    if (urlMemo[0] === href) return urlMemo[1];
    let out = '';
    try { const u = new URL(href); out = u.origin + u.pathname; } catch {}
    urlMemo = [href, out];
    return out;
  };
  window.addEventListener('pagehide', () => { clearTimeout(tallyTimer); tallyFlush(); });

  // 行の種類: 配信のチャットの規則は live、ほかは site（流れるコメントは nico の道で別に渡す）。compact では決めない（ニコ生の行も compact）
  // 作品の本文の規則（opt.fic）は fic。ほかのふつうの行は、ページの種類（P）で fic・ref・fan か site（pageKind）
  // チェック「冗談を表示させやすくする」が入なら、流れるコメント・配信のチャットは nicoj・livej の組（vp を聞かない）
  const nicoKind = () => 'nico';
  const kindOf = (opt) => (opt && opt.nico ? 'nico' : opt && opt.live ? 'live' : opt && opt.fic ? 'fic' : pageKind());
  // 攻撃とみなさない語: 文に入っている語（背景も同じ当たりで、注を足すか中継に渡す）。当たった語も鍵に入れる
  const nwOf = (text) => globalThis.jevNotAttackHits(text, settings.notAttack); // 無料枠でも（3.2.0。中継が注を足す）
  const nwKey = (text) => JSON.stringify(nwOf(text));
  const sameNw = (scores, text) => JSON.stringify((scores && scores.nw) || []) === nwKey(text); // 答えが、今の設定での当たりで聞いたものか
  const ckey = (text, kind, ytVid = '') => `${curQv(kind)}\n${nwKey(text)}\n${ytVid ? `V:${ytVid}\n` : ''}${text}`;
  const twins = new Map(); // 鍵 -> その文を持って順番を待っている要素（答えが来たら全部に当てる）
  function remember(text, scores, src, kind, ytVid = '') {
    look(text);
    if (scores.qv !== curQv(kind) || !sameNw(scores, text)) return; // 経路が変わる前に出した問い合わせの答え（古い組）・攻撃とみなさない語の当たりが変わる前の答え: 覚えず、当てもしない（聞き直しの答えを待つ）
    const k = ckey(text, kind, ytVid);
    scoreCache.set(k, scores);
    if (scoreCache.size > SCORE_CACHE_MAX) scoreCache.delete(scoreCache.keys().next().value);
    const set = twins.get(k);
    if (!set) return;
    twins.delete(k);
    const hit = [];
    for (const el of set) {
      const st = state.get(el);
      if (!st || st.text !== text || !el.isConnected) continue;
      if (st.sent && st.scores && st.scores.qv === scores.qv && (st.scores.topics || !scores.topics) && sameNw(st.scores, text)) continue; // もう答えを持っている（組が違うとき・話題の点数だけ後から来たとき・攻撃とみなさない語の当たりが違うとき・聞き直し待ち（sent が偽）のときは入れ替える）
      st.scores = scores; st.sent = true;
      due.delete(el); io.unobserve(el); scored.add(el);
      hit.push(el);
    }
    for (const el of hit) apply(el);
  }
  // 同じ組の同じ文は 1 回だけ背景に聞く。kind は行の種類（site・nico・live）
  function ask(text, low, kind = 'site', head = false, ytTitle = false, ytVid = '') {
    const k = ckey(text, kind, ytVid);
    const c = scoreCache.get(k);
    if (c && (!ytTitle || (c.topics && typeof c.topics.yt_bait === 'number'))) return Promise.resolve({ scores: c });
    let p = pending.get(k);
    if (!p) {
      const g = routeGen;
      p = send({ type: 'judge', text, low, kind, head, ytTitle, ytVid, url: pageUrl() }).then((r) => {
        if (r && r.scores && g !== routeGen) return { scores: { ...r.scores, qv: '', nw: [] } }; // 経路・問いが変わる前に出した依頼の答え: 覚えず、合わない札にして聞き直しへ回す
        // 点数の束には、どの組の点数かの札 qv をいつも入れる（札の無い返事は q2）。話題の点数・サムネ使用フラグも束に入れて持ち回る
        if (r && r.scores) { r.scores = { ...r.scores, qv: r.qv || 'q2', nw: Array.isArray(r.nw) ? r.nw : [], thumb: !!r.thumb }; if (r.topics) Object.assign(r.scores, { topics: r.topics, tsrc: r.tsrc || '' }); remember(text, r.scores, r.src, kind, ytVid); }
        return r;
      }).finally(() => { if (pending.get(k) === p) pending.delete(k); });
      pending.set(k, p);
    }
    return p;
  }

  let retryTimer = null;
  let dayTimer = null;
  let pauseTimer = null, reviveAt = 0;
  // 背景の休み（通信の失敗が続いた・上限など）が明けたら、止まっていた要素を聞き直す
  function armPause(ms) {
    if (pauseTimer) return;
    pauseTimer = setTimeout(() => { pauseTimer = null; rearm(); }, Math.min(ms, 0x7fffffff - 1000) + 500);
  }
  // 判定が通るようになったら、続けて失敗して諦めた要素（長い不通のあいだ画面の近くにあったもの）も聞き直す。
  // 毎回断られる文で回り続けないよう、1 つの要素につき 2 回まで・30 秒に 1 回まで
  let reviveTimer = null;
  const REVIVE_MS = 5 * 60e3;
  // 画面の近くの要素が全部諦めたあとは、ページから依頼が出ないので上の revive が動かない。諦めた要素があるあいだ、5 分に 1 回だけ見直す（1 要素 2 回までは revive と同じ）
  function armRevive() {
    if (reviveTimer) return;
    reviveTimer = setTimeout(() => {
      reviveTimer = null;
      if (gaveUp.size && active()) revive();
      for (const el of gaveUp) { const st = state.get(el); if (st && (st.rev || 0) < 2) { armRevive(); break; } } // revive が 30 秒の歯止めで動かなかった・途中で諦めた要素が増えた: もう 1 回掛ける
    }, REVIVE_MS);
  }
  function revive() {
    const now = Date.now();
    if (now - reviveAt < 30000) return;
    reviveAt = now;
    for (const el of [...gaveUp]) { const st = state.get(el); if (!st || (st.rev = (st.rev || 0) + 1) > 2) continue; st.tries = 0; st.rq = 0; gaveUp.delete(el); failed.add(el); }
    // H-09: 話題の判定だけ失敗した要素も復旧時に聞き直しへ回す
    if (needTopics()) for (const el of scored) { const st = state.get(el); if (el.isConnected && st && lacksTopics(st)) reaskTopics(el, st); }
    if (failed.size) rearm();
  }
  function rearm(fresh) { // 失敗した要素を、画面の近くにあれば聞き直せる状態に戻す。fresh = 設定が変わった（諦めた要素も、回数を数え直して聞き直す）
    clearTimeout(retryTimer); retryTimer = null;
    clearTimeout(pauseTimer); pauseTimer = null; // 止まっていた要素はここで全部さばく。まだ休み中なら、次の断りが今の残り時間で掛け直す（古い長い予約を残さない）
    if (fresh) { for (const el of gaveUp) { const st = state.get(el); if (st) { st.tries = 0; st.rq = 0; } failed.add(el); } gaveUp.clear(); }
    for (const el of failed) { if (el.isConnected && state.get(el)) watchAgain(el); }
    failed.clear();
  }
  // ミュートの語が入っている要素は、点数なしで「隠す」に決める。許可する語が入っている要素は、点数なしで「隠さない」に決める（ミュートが先）
  // どちらも jev には送らない
  function muted(el, st) {
    const ws = stopOf(st.full || st.text); // 語は、足切り・3,000 字で切る前の全文に当てる
    const cb = !(ws && (ws.mute || ws.allow)) && clickbaitHit(st);
    const sp = !(ws && (ws.mute || ws.allow)) && !cb && localSpamHit(st);
    if (!ws && !cb && !sp) return false;
    if (ws && ws.mute) st.mute = ws.mute;
    else if (ws && ws.allow) st.allow = ws.allow || '';
    else if (cb) st.clickbait = true;
    else st.spam = true;
    st.sent = true;
    look(idOf(st));
    due.delete(el); io.unobserve(el); scored.add(el);
    apply(el);
    return true;
  }
  function request(el) {
    const st = state.get(el);
    if (!st || st.sent || !idOf(st)) return;
    st.sent = true;
    if (muted(el, st)) return; // ミュートの語・許可する語・ローカルスパム・煽りタイトル: jev には送らない
    if (!st.text) { st.sent = false; return; } // 足切りに当たった文（ミュートの照合のためだけに追っている）は送らない
    if (topicNeed && !needTopics()) topicNeed = false; // 話題を切にした等。次に要るようになったとき、聞き直しが走るように
    const ytVid = (settings.ytClickbait && isYt && st.opt && st.opt.title) ? ytVidOf(el) : '';
    st.ytVid = ytVid;
    ask(st.text, !!st.opt.compact, kindOf(st.opt), headOf(st), !!(settings.ytClickbait && isYt && st.opt && st.opt.title), ytVid).then((r) => {
      if (state.get(el) !== st) return; // 答えの前に要素の文が入れ替わった
      if (!r || !r.scores) {
        st.sent = false;
        if (alive && el.isConnected) {
          // 背景が休んでいるあいだの断りは、この要素の失敗に数えない（数えると、休みのあいだに 3 回断られて諦めてしまう）。休みが明けたら聞き直す
          if (r && r.paused > 0 && !r.fatal) { failed.add(el); armPause(r.paused); return; }
          // キーなし・上限などは設定か日付が変わるまで待つ。それ以外は少し置いて聞き直す。続けて失敗したら（毎回断られる文・長い不通）、設定が変わるまで聞かない
          const next = r && r.fatal ? 'day' : globalThis.jevAfterFail(st.tries = (st.tries || 0) + 1);
          if (next === 'stop') { gaveUp.add(el); armRevive(); return; }
          failed.add(el);
          if (next === 'day') armDay(); else if (!retryTimer) retryTimer = setTimeout(rearm, RETRY_MS);
        }
        return;
      }
      if (r.scores.qv !== curQv(kindOf(st.opt)) || !sameNw(r.scores, st.text)) { // 待つあいだに経路・攻撃とみなさない語が変わった: 新しい組で聞き直す
        // 聞き直しても同じ食い違いが続くなら、回り続けない（背景の札とページの見込みがずれたまま）。設定が変わったら rearm(true) が戻す
        if (st.rqGen !== cfgGen) { st.rqGen = cfgGen; st.rq = 0; } // 設定が変わったあとの食い違いは数え直す（続けて設定を変えただけで諦めない）
        if ((st.rq = (st.rq || 0) + 1) > globalThis.JEV_PAGE_TRIES) { st.sent = false; gaveUp.add(el); return; }
        requeue(el, st); return;
      }
      st.rq = 0;
      st.scores = r.scores;
      scored.add(el);
      apply(el);
      if (gaveUp.size) revive();
    });
  }

  function armDay() { // 1 日の上限で止まったものは、日付が変わったら聞き直す（手元の 0 時と、無料枠の日本時間の午前 9 時の早いほう）
    if (dayTimer) return;
    const now = Date.now();
    dayTimer = setTimeout(() => { dayTimer = null; refresh(); }, globalThis.jevNextDayAt(now) - now);
  }

  // 送る・ミュートで隠す前の、見えているかの確かめ: 透明（opacity 0）・visibility:hidden・大きさ 0 の要素は飛ばす（自分で隠した要素は除く）。
  // 見えるようになったら当てるよう、送る順番待ちに残して HIDDEN_RECHECK_MS ごとに見直す
  const HIDDEN_RECHECK_MS = 1000;
  const shown = (el) => {
    if (el.hasAttribute('data-jevh')) return true;
    if (el.checkVisibility && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true, checkOpacity: true, checkVisibilityCSS: true })) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };
  // 画面の中に見えている要素か。ミュートの語は、これに当たればその場で隠す（描く前）。見えている部分の真ん中の点に重なる一番上の要素が、その要素か子孫であることを確かめる
  // （祖先の overflow・clip で切り取られた探り針は当たらない）。枠の中では、同じオリジンの枠をたどってトップの画面の中に見えているかを同じく確かめる（画面の外に置いた枠は当たらない）。
  // 別のオリジンの枠・画面の外の余白・上に重なった要素の下は、ここでは当てず、IntersectionObserver が交わると知らせたときに当てる（祖先の切り取りと枠の位置を含めて計算する）
  const onScreen = (el) => {
    if (!shown(el)) return false;
    const r = el.getBoundingClientRect();
    let w = window, t = el, x0 = r.left, y0 = r.top, x1 = r.right, y1 = r.bottom;
    for (let i = 0; i < 8; i++) {
      x0 = Math.max(x0, 0); y0 = Math.max(y0, 0); x1 = Math.min(x1, w.innerWidth); y1 = Math.min(y1, w.innerHeight);
      if (x1 - x0 < 1 || y1 - y0 < 1) return false;
      const root = t.getRootNode(), hit = (root.elementFromPoint ? root : w.document).elementFromPoint((x0 + x1) / 2, (y0 + y1) / 2);
      if (!hit || !(hit === t || t.contains(hit))) return false;
      if (w === w.top) return true;
      let fe = null;
      try { fe = w.frameElement; } catch {}
      if (!fe) return false;
      const f = fe.getBoundingClientRect(), dx = f.left + fe.clientLeft, dy = f.top + fe.clientTop;
      x0 += dx; x1 += dx; y0 += dy; y1 += dy; t = fe; w = w.parent;
    }
    return false;
  };
  // 送る番: 留まった時間・落ち着いた時間・見えているか・送る速さの上限を満たしたものから
  let pumpTimer = null;
  function pump() {
    pumpTimer = null;
    const now = Date.now();
    tokens = Math.min(BUCKET.cap, tokens + ((now - tokenAt) / 1000) * BUCKET.perSec); tokenAt = now;
    let waiting = false;
    const ptw = ptWaiting();
    G.resetMarks(); // P-1R: コメント欄の目印の覚えは、送る番の回ごと
    const commentOnly = commentGate(); // P-1: 対応サイトでないページで、種類が掲示板・コメント欄・SNS でなければ、汎用検出はコメント欄らしい場所の中だけ送る
    for (const [el, t] of due) {
      const st = state.get(el);
      if (!st || !el.isConnected || st.sent) { due.delete(el); continue; }
      if (!allowed(st)) continue; // 設定が戻れば refresh() が回し直す
      if (t > now) { waiting = true; continue; }
      if (!shown(el)) { due.set(el, now + HIDDEN_RECHECK_MS); waiting = true; continue; } // 見えていない: 送らず、ミュートでも隠さない（見えるようになったら当てる）
      if (stopOf(st.full || st.text)) { due.delete(el); io.unobserve(el); request(el); continue; } // ミュート・許可の語: 送らないので、ページの種類も送る速さの枠も待たない
      if (!st.text) { untrack(el); continue; } // 足切りに当たった文で、ミュートの語がもう当たらない: 状態ごと手放す（語を戻したら追い直す）
      if (ptw && !st.opt.live && !st.opt.fic) { waiting = true; if (isTop && pt.state === 'idle' && !document.prerendering) startPt(); continue; } // ページの種類を待つ（ふつうの行だけ。先読みのあいだは聞かない）
      if (commentOnly && st.opt.generic && !G.inComment(el)) { due.delete(el); io.unobserve(el); gated.add(el); continue; } // 記事の本文・見出し・画面の部品は送らない（種類が掲示板と分かれば ungate が戻す）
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
      if (!st.sent && stopOf(st.full || st.text) && allowed(st) && shown(el)) { due.delete(el); io.unobserve(el); request(el); continue; } // ミュート・許可の語: 送らないので、留まる時間を待たずに当てる
      due.set(el, Math.max(now + DWELL_MS, st.notBefore || 0));
    }
    if (due.size) kick();
  }, { rootMargin: '100% 0px' }); // scrollMargin は足さない: ページ全体が「近い」扱いになり、歯止めが効かなくなる（実測）

  function untrack(el) {
    unhide(el);
    io.unobserve(el); due.delete(el); failed.delete(el); gaveUp.delete(el); scored.delete(el); genericEls.delete(el); gated.delete(el); state.delete(el);
  }

  const keyOf = (text) => text.replace(/[\d\s]+/g, ''); // 数字だけが動く文（カウンタ・時刻）は同じ文として扱う
  // full = 足切り（字数・字の割合）と 3,000 字で切る前の全文。ミュート・許可の語の照合にだけ使い、text（判定に送る文）では当たらないときだけ st.full に持つ
  // （足切りで text が空になった文はミュートの語に当たるときだけ。切った後ろに語がある長い文は、許可の語でも）
  function track(el, text, opt, full = text) {
    const st = state.get(el);
    const key = keyOf(text);
    const ws0 = full && full !== text ? stopOf(full) : null, fl = (ws0 && (ws0.mute || text)) || (full && full !== text && localSpamText(full)) ? full : '';
    if (st && (st.text === text || (text && st.key === key)) && (st.full || '') === fl) {
      // 外して付け直された要素は prune で scored から外れている。答え（点数・ミュート・許可・ローカルスパム・煽り）を持っていれば戻して、今の設定で塗り直す
      // 外しているあいだに設定が変わっていることがあるので、refresh と同じ見直し（語・組・攻撃とみなさない語・話題）を通す
      if (!scored.has(el) && (st.scores || st.mute || st.allow || st.clickbait || st.spam)) {
        scored.add(el);
        if (recheckWords(el, st)) return;
        if (st.scores && (st.scores.qv !== curQv(kindOf(st.opt)) || !sameNw(st.scores, st.text))) { requeue(el, st); return; }
        apply(el);
        if (lacksTopics(st)) reaskTopics(el, st);
      }
      return;
    }
    const now = Date.now();
    const next = { text, key, scores: null, sent: false, opt, notBefore: 0, chg: null, full: fl };
    if (st && st.text) { // 文が書き換わった。落ち着くまで待ち、書き換わり続ける要素は相手にしない
      const c = st.chg && now - st.chg.t0 < 60000 ? { n: st.chg.n + 1, t0: st.chg.t0 } : { n: 1, t0: now };
      next.chg = c;
      next.notBefore = now + SETTLE_MS;
    }
    state.set(el, next);
    scored.delete(el); due.delete(el); failed.delete(el); gaveUp.delete(el); io.unobserve(el);
    unhide(el); // 中身が入れ替わった要素の古い目隠しを外す
    if (!text && !fl) return;
    // ミュート・許可の語に当たる文は、見えている要素にだけ当てる（ページが画面のはるか外・透明・切り取った要素や画面の外の枠に候補の語を並べても、当たったかが分からないように）。
    // 画面の中に見えている要素には待たずにその場で（描く前に隠す。H-15 の quick もここを通る）。それ以外は、画面の近くに来て見えたときに当てる（IntersectionObserver。留まる時間は待たない）
    if (stopOf(fl || text)) { if ((counted.has(idOf(next)) || onScreen(el)) && muted(el, next)) return; io.observe(el); return; }
    if (!text) return;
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
    for (const s of [scored, genericEls, failed, gaveUp]) for (const el of s) if (!el.isConnected) s.delete(el); // P-1R: 止めた要素（gated）は、外れても落とさない（付け直されたら、見直しで送る番に戻す）。手放すのは untrack のとき
    if (twins.size > 2000) twins.clear();
  };

  // ---- ページの種類（P）: 文を判定する前に 1 回だけ「どんな種類のページか」を聞き、ふつうの行の組の頭の 1 文を種類で替える ----
  // トップの枠がページ（# より前の完全な URL）ごとに 1 回聞く（URL が変わったら聞き直す。送るのはオリジンとパスだけ）。シークレットの窓では聞かない（URL と題を送らない）。
  // 答えが来るまで、ふつうの行は待つ（上限 PT_WAIT。過ぎたら、種類なし = ふつうの問いで聞く。あとから答えが来て種類が違えば、聞き直す）。
  // 枠の中の文は、背景がタブごとに覚えたトップの種類を使う（待たない）
  const PT_WAIT = 4000;
  const PT_LONG_MS = 5 * 60e3; // P-1R: 種類の依頼が JEV_PAGE_TRIES 回続けて失敗したあとは、この間隔で聞き直す（前は二度と聞き直さず、目印の無い掲示板が何も送らないままだった）
  // P-5: SPA で URL が変わっても、サイトが題（document.title）をすぐには替えないことがある（Reddit でスレッドから / へ戻ると、前のスレッドの題のまま）。
  // URL が変わる前に最後に見た題（seenTitle）を控え、新しい URL で今の題がそれと同じなら、題を送らない（''。種類は URL と最初の文で見る）。
  // 穴: サイトが pushState の前に題を替え、そのあいだに送る番が回ると、正しい新しい題を「前の題」として控え、新しいページで題を送らない（送らないだけで、古い題は送らない）
  // P-456R（査読の直し）: 題と URL の控えは noteTitle の 1 か所。送る番のほか、<title> の書き換え（head の見張り）・戻る／進む（popstate・hashchange）・
  // 規則と汎用検出の見張り（SPA の DOM の差し替え）・起動のときにも呼ぶ（前は送る番の中だけで、送る番が止まったあとの題の変化や、送る行の無いページを挟んだ移動を取りこぼした）。
  // 移動とみなすのは道（オリジン・パス・ハッシュの道）が変わったときだけ。同じ文書の中でクエリだけ書き換える（?page=2・replaceState）ときは、題を抑えない。
  // 通知の件数（"(1) …"）は比べない
  let seenTitle = null, prevTitle = null, titleUrl = null;
  // 対応サイト（規則のあるサイト）では URL 全体で見る（YouTube の watch?v=A → ?v=B・検索結果は、クエリだけ変わる本物の移動で、題も遅れる）。対応サイトでないページでは道だけで見る（?page=2・replaceState の書き換えで題を抑えない）
  const navKeyOf = (u) => (site ? String(u || '') : String(u || '').replace(/\?[^#]*/, ''));
  const normTitle = (t) => String(t || '').replace(/^\s*\(\d+\+?\)\s*/, '').trim();
  let lastActiveNav = null;
  function onSpaNav() {
    if (!booted) return;
    const nowActive = active();
    if (lastActiveNav === null) { lastActiveNav = nowActive; return; }
    if (nowActive !== lastActiveNav) {
      lastActiveNav = nowActive;
      syncMark();
      if (!nowActive) {
        for (const el of document.querySelectorAll('[data-jevh]')) unhide(el);
      } else {
        startSite(); scanSite(); syncGeneric();
      }
      announce(true, true);
    } else if (nowActive && (settings.excludeAccounts || []).length) {
      for (const el of scored) if (postAuthorExcluded(el)) unhide(el);
    }
  }
  function noteTitle() {
    if (!isTop) return;
    const u = ptUrl(), t = document.title;
    if (titleUrl === null) { titleUrl = u; seenTitle = t; return; }
    if (navKeyOf(u) !== navKeyOf(titleUrl)) { prevTitle = seenTitle; onSpaNav(); } // 移った: 前のページで最後に見た題を控え、除外チャンネル遷移時の active 変化も同期
    titleUrl = u; seenTitle = t;
  }
  const titleHeld = () => prevTitle !== null && !!document.title && normTitle(document.title) === normTitle(prevTitle);
  const titleToSend = () => (titleHeld() ? '' : String(document.title || '').slice(0, 200));
  const pt = { url: '', state: 'idle', kind: 'site', pt: '', ps: null, at: 0, w0: 0, failN: 0, failAt: 0, failFatal: false }; // failN・failAt・failFatal = 種類の依頼が失敗した回数・時刻・上限などで断られたか。at = ふつうの行を待たせ始めた時刻、w0 = 聞いている途中で URL が変わったときに引き継ぐ at
  let framePt = null; // 枠の中: トップの種類 { kind, pt, ps }
  let frameUntil = 0; // 枠の中: トップの種類をここまで待つ（背景がまだ持っていないとき）
  // 作品の本文の規則があるホスト（AO3）では、ページの種類を聞かない: 規則が先で、本文の外（前書き・あとがき・読者のコメント）はふつうの問い（査読の直し）
  const ptOn = () => !incognito && active() && !ficBodyNow() && (!site || site.generic);
  // ページを見分ける印は # より前の完全な URL（?v= などクエリでページが分かれるサイトも、別のページとして聞く）。背景はこれを手元の覚え書きの鍵にだけ使い、送るのはオリジンとパス（pageUrl）だけ
  // 共有・追跡用の印（同じページを別のページにしてしまう）は落とす。412b865 と同じ一覧で、背景も鍵にする前に同じく落とす
  const TRACK = /^(utm_\w+|fbclid|gclid|igshid|si|s|t|ref|ref_src|ref_url|feature|from|pp)$/;
  let ptMemo = ['', ''];
  const ptUrl = () => {
    const href = location.href;
    if (ptMemo[0] === href) return ptMemo[1];
    let out = href.split('#')[0];
    try { const u = new URL(out); for (const k of [...u.searchParams.keys()]) if (TRACK.test(k)) u.searchParams.delete(k); out = u.origin + u.pathname + (u.searchParams.size ? '?' + u.searchParams : ''); } catch {}
    if (/^#!?\//.test(location.hash)) out += location.hash.slice(0, 200); // P-1R: ハッシュで画面を切り替えるアプリ（#/board → #/article）は、画面ごとに種類を聞き直す（手元の鍵だけ。送る URL には入れない）
    ptMemo = [href, out];
    return out;
  };
  function pagePt() {
    if (ficBodyNow()) return '';
    if (!isTop) return framePt ? String(framePt.pt || '') : '';
    return ptOn() && pt.state === 'done' && pt.url === ptUrl() ? String(pt.pt || '') : '';
  }
  // P-1（ユーザー承認済み）: 対応サイト（規則・Mastodon・作品の本文の規則のホスト）でないページの汎用検出は、ページの種類が discussion のときだけページ全体を送り、
  // それ以外（ニュース・辞書・小説・ファン wiki・種類なし・種類の依頼の失敗・上限まで答えが無い・シークレットの窓で聞かない）はコメント欄らしい場所の中だけ送る。
  // 規則と汎用検出を併用する対応サイト（Togetter・ニコニコ大百科・カクヨム・Steam）の汎用検出の側には当てない（今の挙動のまま）
  const commentGate = () => !supported() && pagePt() !== 'discussion';
  // ページの種類が決まったか（答えが来た・失敗した・上限まで待った・聞かない場合）。トップの枠だけが使う（状態の表示）
  const ptSettled = () => !ptOn() || (pt.state === 'done' && pt.url === ptUrl());
  // 種類が掲示板と分かった（あとから来た答え・枠の中への知らせ）: 止めていた要素を送る番に戻す
  function ungate() {
    if (!gated.size || commentGate()) return;
    releaseGated();
  }
  // 止めていた要素を、もう一度送る番の見直しに回す（画面の近くに来れば、送る番でページの種類を待ち・聞き直し、種類が掲示板でなければまた止める）。
  // ページの種類は送る番に要素があるときだけ聞き直すので、種類の依頼が失敗したあと・設定やキーが変わったあとに、これを呼ばないと聞き直しが起きない
  function releaseGated() {
    if (!gated.size) return;
    for (const el of [...gated]) { const st = state.get(el); if (!st || st.sent || !st.text) { gated.delete(el); continue; } if (el.isConnected) { io.observe(el); gated.delete(el); } } // P-1R: 外れている要素は控えに残す
    kick();
  }
  let ptRetryTimer = null;
  // 種類の依頼を聞き直せる時刻: 上限などで断られたら日付が変わってから、続けて JEV_PAGE_TRIES 回失敗したら PT_LONG_MS ごと、それまでは RETRY_MS ごと（P-1R）
  const ptRetryAt = () => (pt.failFatal ? globalThis.jevNextDayAt(pt.failAt) : pt.failAt + (pt.failN >= globalThis.JEV_PAGE_TRIES ? PT_LONG_MS : RETRY_MS));
  function armPtRetry() { // 種類の依頼が失敗した・休みで断られた: 聞き直せる時刻に、止めていた要素を見直しに回す
    clearTimeout(ptRetryTimer); ptRetryTimer = null;
    if (!pt.failAt) return;
    const at = ptRetryAt();
    ptRetryTimer = setTimeout(() => { ptRetryTimer = null; releaseGated(); }, Math.max(0, at - Date.now()) + 100);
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
    noteTitle(); // P-5・P-456R: 題と URL の控え
    if (pt.url !== u) Object.assign(pt, { url: u, state: 'idle', kind: 'site', pt: '', ps: null, at: 0, w0: pt.state === 'asking' ? pt.at : pt.state === 'idle' ? pt.w0 : 0, failN: 0, failAt: 0, failFatal: false }); // 聞いている途中で URL が変わったら、待たせる期限は最初に聞いた時刻から数える（クエリを書き換え続けるページでも、上限のあとは種類なしで進む）
    if (pt.state === 'done') {
      // 種類の依頼が失敗していたら、間を置いて聞き直す（次に送る行が出たときだけ。JEV_PAGE_TRIES 回まで。上限などで断られたときは日付が変わってから）
      if (!pt.failAt || Date.now() < ptRetryAt()) return false;
      Object.assign(pt, { state: 'idle', failAt: 0 });
      return true;
    }
    if (pt.state === 'asking' && Date.now() - pt.at > PT_WAIT) { Object.assign(pt, { state: 'done', kind: 'site', pt: '', ps: null }); announce(); return false; } // 待つのは上限まで（P-1: 種類なしとして、状態の表示を見直す）
    return true;
  }
  // 最初の文: 送る番を待っている、ふつうの行の文（usable を通り、ミュート・許可の語に当たらず、打ちかけの写しでないもの）を、ページの上からの位置の順に 6 件
  function startPt() {
    Object.assign(pt, { state: 'asking', at: pt.w0 && Date.now() - pt.w0 < 2 * PT_WAIT ? pt.w0 : Date.now(), w0: 0 }); // 引き継ぐのは間もないときだけ（URL が変わってから長く行が無かったときは、新しく待つ）
    const url = pt.url, list = [];
    const now = Date.now();
    for (const [el, t] of due) {
      const st = state.get(el);
      if (!st || st.sent || !st.text || !el.isConnected || st.opt.live || st.opt.fic || t > now || !allowed(st) || stopOf(st.full || st.text) || !shown(el)) continue; // 送る条件を満たした文だけ（止めている汎用検出の文・通り過ぎただけの文・ミュートと許可の語の文・見えていない文は入れない）
      list.push([el.getBoundingClientRect().top + scrollY, st.text]);
    }
    // 空白の並びは 1 字にまとめるが、改行を含む並びは改行のまま残す（背景が行ごとの伏せ字の決まりを当ててから 1 行にまとめる。字数は前と同じ）
    const first = list.sort((a, b) => a[0] - b[0]).slice(0, 6).map(([, t]) => t.replace(/\s+/g, (m) => (m.includes('\n') ? '\n' : ' ')).slice(0, 160)).join(' / ').slice(0, 900);
    noteTitle();
    send({ type: 'pagetype', url: pageUrl().slice(0, 300), key: url, title: titleToSend(), titleHeld: titleHeld(), first }).then((r) => { // P-456R: titleHeld = 題を抑えた印（題が本当に空のページと分ける）
      if (pt.url !== url) return; // 待つあいだに別のページへ移った
      Object.assign(pt, r && r.kind ? { state: 'done', kind: globalThis.jevKind(r.kind), pt: String(r.pt || ''), ps: r.ps || null, failN: 0, failAt: 0 } : (r && r.paused > 0 && !r.fatal ? { state: 'done', kind: 'site', pt: '', ps: null, failAt: Date.now() + r.paused - RETRY_MS, failFatal: false } // 休みを理由に送らずに断られた: 回数に数えず、休みが明けてから聞く
        : { state: 'done', kind: 'site', pt: '', ps: null, failN: pt.failN + 1, failAt: Date.now(), failFatal: !!(r && r.fatal) }));
      syncKinds(); // 種類の違う答えを持つ要素を聞き直す（上限を過ぎてから来た答え・SPA で URL が変わる前に点数の付いた要素）
      armPtRetry(); // P-1: 失敗したら、聞き直せる時刻に止めていた要素を見直しに回す
      kick();
    });
  }
  // 種類が変わった（あとから来た答え・枠の中への知らせ）: 今の組と違う点数を持つ要素を、新しい組で聞き直す
  function syncKinds() {
    cfgGen++;
    ungate(); announce();
    let n = 0;
    for (const el of [...scored]) {
      const st = state.get(el);
      if (!st || !st.scores || !el.isConnected) continue;
      if (st.scores.qv === curQv(kindOf(st.opt))) { apply(el); if (lacksTopics(st) && reaskTopics(el, st)) n++; continue; } // 種類が決まって隠れなくなった要素も、話題を聞く
      requeue(el, st); n++;
    }
    if (n) kick();
  }
  if (!isTop) {
    try { chrome.runtime.onMessage.addListener((m) => { if (m && m.type === 'pt') { framePt = m.pt ? { kind: m.kind, pt: m.pt, ps: m.ps || null } : null; if (!framePt) frameUntil = Date.now() + PT_WAIT; syncKinds(); } }); } catch {}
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
  let feedPath = location.pathname;
  function scanSite() {
    noteTitle(); // P-456R: SPA の DOM の差し替えで、URL の変化と題を控える
    if (!site || !active()) return;
    kakuGen++;
    // P-4: パスが変わった（SPA で一覧 ⇄ スレッド）: 使い回された投稿の要素も、今のページで見出しかを出し直す
    // P-456R: 出し直しで表示に戻った投稿は、syncKinds と同じく話題を聞き直す（隠れていたあいだは話題を聞かない決まり。R1-06）
    if (location.pathname !== feedPath) { feedPath = location.pathname; let n = 0; for (const el of [...scored]) { const st = state.get(el); if (st && st.opt.headFeed && el.isConnected) { apply(el); if (lacksTopics(st) && reaskTopics(el, st)) n++; } } if (n) kick(); }
    for (const r of site.rules) {
      let list;
      try { list = document.querySelectorAll(r.post); } catch { continue; }
      for (const el of list) {
        if (skipped(el, r)) { if (state.has(el)) untrack(el); continue; } // 送らない投稿（前に拾っていたら、目隠しも外して手放す）
        const full = ruleText(el, r);
        track(el, usable(full), r, full); // ミュートの語は、足切りより前の全文に当てる
      }
    }
    prune();
  }
  // 答えを覚えている投稿が描き直されたときは、描画の前にその場で隠す（一瞬見える、を避ける）
  function quick(recs) {
    if ((!scoreCache.size && !(settings.mute || []).length) || !postSel || !active()) return; // ミュートの語があれば、点数がまだ無くても見る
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
      const full = ruleText(el, r), t = usable(full);
      if ((t && scoreCache.has(ckey(t, kindOf(r)))) || muteHit(full) || localSpamText(full)) track(el, t, r, full);
      break;
    }
  }
  let siteTimer = null, siteObserver = null, siteDirty = new Set(), siteFull = false;
  function scanSiteNodes(nodes) {
    noteTitle();
    if (!site || !active()) return;
    if (location.pathname !== feedPath || siteFull || nodes.size > 80) { siteFull = false; scanSite(); return; }
    kakuGen++;
    for (const el of nodes) {
      if (!el.isConnected) continue;
      for (const r of site.rules) {
        if (!el.matches(r.post)) continue;
        if (skipped(el, r)) { if (state.has(el)) untrack(el); break; }
        const full = ruleText(el, r);
        track(el, usable(full), r, full);
        break;
      }
    }
    prune();
  }
  function startSite() {
    if (siteObserver || !site || !document.documentElement) return;
    try { postSel = site.rules.map((r) => r.post).join(','); document.querySelector(postSel); } catch { postSel = ''; }
    siteObserver = new MutationObserver((recs) => {
      if (!isExtAlive()) return;
      // H-29: サイトが data-jevh 属性を消したら隠し直す（自分で付けた記録は無視）
      let hasDom = false;
      for (const r of recs) {
        if (r.type === 'attributes') {
          if (r.attributeName === 'data-jevh' && !r.target.hasAttribute('data-jevh') && active() && state.get(r.target)) apply(r.target);
          continue;
        }
        if (r.type === 'characterData') {
          // 動画再生秒数など、投稿要素の外のテキスト変化は無視して全件再走査を防ぐ
          const p = r.target.parentElement;
          const outer = postSel && p ? p.closest(postSel) : null;
          if (!outer) continue;
          siteDirty.add(outer);
          hasDom = true;
          continue;
        }
        // childList
        if (!postSel) { siteFull = true; hasDom = true; continue; }
        const t = r.target.nodeType === 1 ? r.target : r.target.parentElement;
        const outer = t && t.closest(postSel);
        if (outer) { siteDirty.add(outer); hasDom = true; }
        for (const node of r.addedNodes) {
          if (node.nodeType !== 1) continue;
          if (node.matches(postSel)) { siteDirty.add(node); hasDom = true; }
          else if (node.querySelector) {
            for (const el of node.querySelectorAll(postSel)) {
              siteDirty.add(el); hasDom = true;
              if (siteDirty.size > 80) { siteFull = true; break; }
            }
          }
          if (siteFull) break;
        }
      }
      if (!hasDom) return;
      quick(recs);
      if (siteTimer) return;
      siteTimer = setTimeout(() => {
        siteTimer = null;
        if (!isExtAlive()) return;
        const batch = siteDirty; siteDirty = new Set();
        scanSiteNodes(batch);
      }, 300);
    });
    siteObserver.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['data-jevh'] });
    scanSite();
  }

  // ---- それ以外の全ページ（汎用検出） ----
  let watcher = null;
  const GENERIC_OPT = { generic: true };
  const GENERIC_HEAD_OPT = { generic: true, head: true }; // 見出しだけの行（判定基準の変更の案 1）
  // F1: 作品の本文だと規則で分かる所（AO3 の章の本文）。汎用検出のかたまりのうち、本文の中にあるものだけ作品の本文の組で聞く（測ったのと同じ単位）。
  // 章の頭の概要・前書き・章の終わりのあとがき・読者のコメントは作者や読者の言葉なので外す（ページの種類より規則が先）
  // path があるものは、その道のページだけ（カクヨムは各話のページだけ。ランキングなどはページの種類で決める）。本文はカクヨムでは規則（fic: true）で拾う
  const FIC_BODY = [
    { host: /(^|\.)archiveofourown\.org$/, body: '#chapters > div.userstuff, #chapters div.userstuff.module[role="article"]', not: '.preface, #summary, #notes, .end.notes, .notes, #comments_placeholder, #feedback' },
    { host: /^kakuyomu\.jp$/, path: /^\/works\/[^/]+\/episodes\/[^/]+/, body: '.widget-episodeBody', not: '.widget-cheerComment, #episodeFooter' },
  ];
  const ficBodyNow = () => FIC_BODY.find((f) => f.host.test(host) && (!f.path || f.path.test(location.pathname))) || null;
  const GENERIC_FIC_OPT = { generic: true, fic: true };
  const GENERIC_FIC_HEAD_OPT = { generic: true, fic: true, head: true };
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
  function waitLogin() { // ログイン画面が消えたら（モーダルを閉じた等）・設定のパスから移ったら、調べ直す
    if (loginTimer) return;
    loginTimer = setInterval(() => {
      if (!genericStatic()) { clearInterval(loginTimer); loginTimer = null; return; }
      if (loginPage() || secretPath()) return;
      clearInterval(loginTimer); loginTimer = null;
      if (watcher) { watcher.stop(); watcher = null; }
      syncGeneric(); kick(); announce();
    }, 2000);
  }
  // たたんだ投稿が、祖先（閉じた details など）のせいで見えないだけか（そのあいだの走査では「かたまりでない」と返るが、目隠しは外さない）
  const hiddenOnly = (h) => h.getAttribute('data-jevh') === 'collapse' && !!h.checkVisibility && !h.checkVisibility({ visibilityProperty: true });
  function onUnits(units, roots) {
    noteTitle(); // P-456R: SPA の DOM の差し替えで、URL の変化と題を控える
    if (!genericOk()) { announce(); if (genericStatic()) waitLogin(); return; } // P-1R: 動いているときの名乗りは、かたまりを足したあと（終わり）だけ（頭でも名乗ると、コメント欄を描き直すたびに nocomment と on を往復した）
    const now = new Set(units.map((u) => u.el));
    for (const r of roots) { // 調べ直した範囲で、もう「かたまり」でなくなった要素の目隠しを外す
      if (r.nodeType !== 1) continue;
      for (const h of [r, ...r.querySelectorAll('[data-jevh]')]) {
        const st = state.get(h);
        if (st && st.opt.generic && !now.has(h) && !G.skippedUp(h) && !hiddenOnly(h)) untrack(h); // 飛ばす条件の下にあるだけ（ダイアログの間の aria-hidden など）なら外さない。条件が外れたら属性の見張りで走査し直す
      }
    }
    // シャドウ DOM の中の要素は上の querySelectorAll では届かないので、追っている要素の側から見る（調べ直した範囲の中にあって、もう「かたまり」でないもの）
    for (const h of [...genericEls]) {
      if (now.has(h) || !(h.getRootNode() instanceof ShadowRoot)) continue;
      let inRoot = false;
      for (let p = h; p && !inRoot; p = p.parentElement || (p.getRootNode() instanceof ShadowRoot ? p.getRootNode().host : null)) inRoot = roots.includes(p);
      if (inRoot && !G.skippedUp(h) && !hiddenOnly(h)) untrack(h);
    }
    for (const u of units) {
      const st = state.get(u.el);
      if (st && !st.opt.generic) continue; // 対応サイトの規則が持っている要素には触らない
      if (postSel && (u.el.closest(postSel) || u.el.querySelector(postSel))) continue; // 規則の投稿の中・外側も触らない
      if (isDraft(u.full || u.text)) continue;
      genericEls.add(u.el);
      // u.full = 足切りに当たった（u.text が空）か 3,000 字で切ったかたまりの、切る前の全文（ミュートの語の照合だけに使う）
      track(u.el, u.text && usable(u.text), inFic(u.el) ? (u.head ? GENERIC_FIC_HEAD_OPT : GENERIC_FIC_OPT) : u.head ? GENERIC_HEAD_OPT : GENERIC_OPT, u.full || u.text);
    }
    prune();
    // P-1R: 止めた要素のうち、あとからコメント欄の目印が現れた（見出しが入った・入れ物に印が付いた・付け直された）ものを、送る番に戻す
    if (gated.size) { G.resetMarks(); for (const el of [...gated]) { const st = state.get(el); if (el.isConnected && st && !st.sent && st.text && G.inComment(el)) { gated.delete(el); io.observe(el); } } }
    announce(); // P-1: あとから読み込まれたコメント欄で「コメント欄が見つかりません」から戻す
  }
  function syncGeneric() {
    if (genericStatic()) {
      if (!watcher && document.body) watcher = G.watch(onUnits, {
        maxText: MAX_TEXT,
        onCheck: isExtAlive,
        onUnhidden: (el) => { if (active() && state.get(el) && !el.hasAttribute('data-jevh')) apply(el); },
        ...((settings.mute || []).length ? { keepIf: (t) => !!muteHit(t) } : {}),
      }); // 足切りに当たる投稿らしいかたまりも、ミュートの語に当たれば返してもらう（語が無ければ頼まない）
    } else if (watcher) {
      watcher.stop(); watcher = null;
      for (const el of [...genericEls]) untrack(el);
    }
  }

  // ---- ニコニコ動画の流れるコメント（canvas）。nico-main.js がページ側で受け渡しと描画の止めを担当 ----
  // 動画全体を一度に聞かない: 再生位置の少し先までを、再生に合わせて聞いていく。裏のタブでは聞かない。
  // perPage = 聞く数の歯止め。動画（パス）ごとではなく、この文書（タブ）で perMs あたりに数える（ページのスクリプトが history.pushState で数え直させられないように）
  const NICO = { ahead: 120000, behind: 2000, workers: 4, perPage: 3000, perMs: 30 * 60e3 };
  const nico = { gen: 0, scores: new Map(), muted: new Map(), bodies: new Set(), lastBlock: '', queue: [], busy: 0, tokens: NICO.perPage, tokenAt: Date.now(), timer: null, path: '', stopped: false, stale: null };
  const nicoOn = () => active() && settings.nicoDanmaku;
  const nicoVideo = () => document.querySelector('video[data-name="video-content"]') || document.querySelector('video');
  const nicoTime = () => {
    const v = nicoVideo();
    if (nico.stale) { // 動画を移った直後は、前の動画の再生位置がまだ残っている。巻き戻るか 10 秒たつまでは 0 として扱う
      if (!v || v.currentTime < nico.stale.t - 0.5 || Date.now() - nico.stale.at > 10000) nico.stale = null; else return 0;
    }
    return v ? v.currentTime * 1000 : 0;
  };
  // ニコ生（live.nicovideo.jp）の右コメントパネルで隠したコメントの生テキストを nico-main.js へ送り、画面上の弾幕 canvas も隠す
  let nicoLiveLastBlock = '';
  function nicoLivePostBlock() {
    if (host !== 'live.nicovideo.jp' || !isTop) return;
    const texts = [], lines = [];
    if (nicoOn()) {
      const seen = new Set();
      for (const row of document.querySelectorAll('.comment-panel [role="row"][data-comment-type][data-jevh]')) {
        const ct = row.querySelector('.comment-text');
        const raw = ct ? ct.textContent : '';
        if (!raw) continue;
        const tr = raw.trim();
        if (!seen.has(raw)) { seen.add(raw); texts.push(raw); }
        if (tr && !seen.has(tr)) { seen.add(tr); texts.push(tr); }
        if (raw.includes('\n')) {
          for (const line of raw.split('\n')) {
            if (line.replace(/[^\p{L}\p{N}]/gu, '').length >= 6) lines.push(line);
          }
        }
      }
    }
    const key = texts.join('\u0000') + '\u0001' + lines.join('\u0000');
    if (key === nicoLiveLastBlock) return;
    nicoLiveLastBlock = key;
    window.postMessage({ jev: 'blockset', texts, lines }, location.origin);
  }
  function nicoPostBlock() {
    const texts = [];
    if (nicoOn()) {
      for (const [body, sc] of nico.scores) if (!revealed.has(norm(body)) && verdict(sc).hide) texts.push(body);
      for (const body of nico.muted.keys()) if (!revealed.has(norm(body))) texts.push(body);
    }
    const key = texts.join('\u0000');
    if (key === nico.lastBlock) return;
    nico.lastBlock = key;
    // 複数行のコメントは行ごとに描かれるので、行も止める（lines）。ただし、今の一覧の隠していないコメント（まだ判定していないものも）と同じ文の行は入れない
    // （ほかの人の同じ文の 1 行のコメントまで止めない）。短い行は無関係なコメントと同じ文になりやすいので入れない
    const hid = new Set(texts), lines = [];
    for (const t of texts) if (t.includes('\n')) for (const line of t.split('\n')) if (line.replace(/[^\p{L}\p{N}]/gu, '').length >= 6 && !(nico.bodies.has(line) && !hid.has(line))) lines.push(line);
    window.postMessage({ jev: 'blockset', texts, lines }, location.origin);
    for (const t of texts) countHid(norm(t)); // 止める一覧に入れた数（実際に流れた数ではない）。ほかの道と同じく、整えた文で数える（同じ文は 1 つ）
  }
  function nicoPump() {
    clearTimeout(nico.timer); nico.timer = null;
    if (!nicoOn() || !nico.queue.length || nico.stopped) return;
    if (document.hidden) return;
    { const n0 = Date.now(); nico.tokens = Math.min(NICO.perPage, nico.tokens + ((n0 - nico.tokenAt) * NICO.perPage) / NICO.perMs); nico.tokenAt = n0; }
    if (nico.tokens < 1) { if (!nico.timer) nico.timer = setTimeout(nicoPump, 5000); return; } // 歯止めに届いた: 少しずつ戻るのを待つ
    const gen = nico.gen, t = nicoTime(), now = Date.now();
    while (nico.busy < NICO.workers && nico.tokens >= 1) {
      let best = -1;
      for (let i = 0; i < nico.queue.length; i++) {
        const q = nico.queue[i], v = q.vpos;
        if ((q.notBefore || 0) > now) continue;
        if (v >= t - NICO.behind && v <= t + NICO.ahead && (best < 0 || v < nico.queue[best].vpos)) best = i;
      }
      if (best < 0) break;
      const q = nico.queue.splice(best, 1)[0];
      nico.busy++;
      if (!q.counted) { q.counted = true; nico.tokens--; }
      ask(q.text, true, nicoKind()).then((r) => {
        if (gen !== nico.gen) return; // 別の動画に移った。数え直し済み
        nico.busy--;
        if (r && r.scores && (r.scores.qv !== curQv(nicoKind()) || !sameNw(r.scores, q.text))) { if ((q.rq = (q.rq || 0) + 1) <= globalThis.JEV_PAGE_TRIES) nico.queue.push(q); nicoPump(); return; } // 同じ食い違いが続くなら、その文は聞き直さない // 経路・攻撃とみなさない語が変わる前に出した答え: 使わず、新しい組で聞き直す
        if (r && r.scores) { for (const b of q.bodies) nico.scores.set(b, r.scores); nicoPostBlock(); nicoPump(); return; }
        nico.queue.push(q);
        if (r && r.paused > 0 && !r.fatal) { q.notBefore = Date.now() + r.paused + 500; nicoPump(); return; } // 背景が休んでいる: 失敗に数えず、休み明けに聞く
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
    if (moved) { nico.stale = nico.path && v0 && v0.currentTime > 2 ? { t: v0.currentTime, at: Date.now() } : null; } // はじめての一覧（前の動画が無い）では、今の位置をそのまま使う
    nico.gen++; nico.scores = new Map(); nico.muted = new Map(); nico.bodies = new Set(items.slice(0, 5000).filter((it) => it && typeof it.body === 'string').map((it) => it.body)); nico.queue = []; nico.busy = 0; nico.stopped = false; nico.path = location.pathname;
    if (!nicoOn()) return; // 入れ直したら refresh() が取り直す
    const byText = new Map();
    for (const it of items.slice(0, 5000)) {
      if (!it || typeof it.body !== 'string') continue;
      const full = norm(it.body), ws = stopOf(full);
      if (ws && ws.mute) { look(full); nico.muted.set(it.body, ws.mute); continue; } // ミュートの語: 聞かずに止める（長さ・字数の足切りより前に、全文で当てる）
      if (it.body.length > 300) continue;
      const text = usable(full);
      if (!text) continue;
      const v = Number(it.vposMs) || 0;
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
  const EXT_COMMENT_SEL = 'iframe[src*="disqus.com"], iframe[src*="giscus.app"], iframe[src*="utteranc.es"], iframe[src*="facebook.com/plugins/comments"], iframe[src*="hyvor.com"], iframe[src*="commento"], iframe[src*="cusdis.com"], iframe[src*="talkyard"], #disqus_thread iframe, .fb-comments iframe';
  function pageState() {
    if (!globalThis.jevConsented(settings)) return 'consent';
    if (!settings.enabled) return 'off';
    if (excluded()) return 'exclude';
    if (!listed() && !settings.generic && !supported()) return 'unlisted'; // 対応サイトでも使うサイトでもない（何も送らない）
    if (site) return 'on'; // 対応サイトの規則がある
    if (hostIsLocal && !listed()) return 'local';
    if (hostIsPrivate && !listed()) return 'private';
    if (document.designMode === 'on' || (document.body && document.body.isContentEditable)) return 'edit';
    if (loginPage()) return 'login';
    if (secretPath()) return 'secret';
    // P-1: 種類が決まって掲示板でもなく、コメント欄らしい場所のかたまりも無い（何も送っていない）
    // P-1R: シークレットの窓（種類を聞かない = 本当に何も送っていない）は nocommentinc、種類の依頼が失敗・時間切れで分からないあいだは ptfail（あとで聞き直す）、
    // 種類が分かってコメント欄が無いのは nocomment（外部サービスのコメント iframe があれば extcomment）
    if (commentGate() && ptSettled()) {
      G.resetMarks();
      if (![...genericEls].some((el) => el.isConnected && G.inComment(el))) {
        if (document.querySelector(EXT_COMMENT_SEL)) return 'extcomment';
        return !ptOn() ? 'nocommentinc' : !pagePt() ? 'ptfail' : 'nocomment';
      }
    }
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
    // P-456R: 題の変化（<title> の書き換え）と戻る／進むで、題と URL を控える。最初のページの題もここで控える（送る行の無いページから移っても、前の題を持つ）
    try {
      noteTitle();
      const tObs = new MutationObserver(() => noteTitle());
      const hookTitle = () => { if (document.head) tObs.observe(document.head, { childList: true, subtree: true, characterData: true }); };
      if (document.head) hookTitle(); else document.addEventListener('DOMContentLoaded', hookTitle, { once: true });
      window.addEventListener('popstate', () => noteTitle()); window.addEventListener('hashchange', () => noteTitle());
      if (isYt) window.addEventListener('yt-navigate-finish', () => { noteTitle(); onSpaNav(); if (active()) scanSite(); });
    } catch {}
    window.addEventListener('pageshow', (e) => { if (e.persisted) announce(true, true); }); // 「戻る」で前のページがそのまま戻ったとき（タブ別の表示は Chrome が消している）
    try { chrome.runtime.onMessage.addListener((m, sender, reply) => { if (m && m.type === 'ping') reply({ ok: true, state: booted ? pageState() : '', account: currentPageAccount() }); }); } catch {}
  }

  // ---- 共通 ----
  let wasNico = false, muteKey = '', topicNeed = false;
  // 話題の点数が要るか（背景と同じ条件: 話題のどれかが入）
  const needTopics = () => globalThis.jevTopicsOn(settings.topics); // 話題のどれかが入のときだけ（無料枠でも。既定は全部 切なので聞かない）
  // いまの経路の組（自分のキー = q3 / 無料枠 = q2）
  // いまの経路での、行の種類ごとの組（自分のキー = q4・q4n・q4l / 無料枠 = どれも q2）
  // 自分のキーがあって、高度な設定の基本の問いを保存しているときは、背景はどの行にも札 custom で答える（background.js の judgeOne）。ページ側も同じ札を待つ。
  // キーそのものは読まない。背景が storage に置く有無の印（hasKey）だけを見る
  let hasKey = false;
  const customOn = () => hasKey && Array.isArray(settings.customQuestions) && settings.customQuestions.length > 0;
  const curQv = (kind) => (customOn() ? 'custom' : hasKey && /^gemini/i.test(settings.model || '') ? globalThis.jevQvFor(true, kind).replace(/^q7/, 'q6') : globalThis.jevQvFor(true, kind)); // Google Gemini は noul の q6 系、その他は 5 択 choice の q7 系
  let topicGen = 0; // 話題を切 → 入にした回数（話題の聞き直しの回数 st.tq を数え直す）
  let cfgGen = 0; // 設定・ページの種類が変わった回数（食い違いの回数 st.rq を、同じ設定のあいだだけで数えるため）
  let routeQv = '', routeGen = 0; // routeGen = 経路・カスタムの問いが変わった回数（変わる前に出した依頼の答えを見分ける）
  const routeSig = () => [curQv('site'), curQv('nico'), curQv('live'), customOn() ? JSON.stringify(settings.customQuestions) : ''].join(','); // カスタムの問いは中身が変わっても札は同じなので、中身も印に入れる
  // 聞き直しに回す（答えが来るまで、今の表示はそのまま）
  function requeue(el, st) {
    st.sent = false;
    const k = ckey(st.text, kindOf(st.opt));
    let set = twins.get(k);
    if (!set) twins.set(k, set = new Set());
    set.add(el); watchAgain(el);
  }
  // 聞き直しの見張り（requeue と rearm が使う）。自分で隠して箱が無くなった要素（「非表示」の display:none。たたんだかたまりの 2 行目以降も）は、IntersectionObserver が交差を知らせないので、
  // 送る順番待ちへ直に入れる（送る速さの枠・ページの種類待ちは pump でそのまま効く）。それ以外は今までどおり、画面の近くに来たら聞く
  function watchAgain(el) {
    if (el.hasAttribute('data-jevh') && el.getClientRects().length === 0) { io.unobserve(el); due.set(el, Date.now()); kick(); } else io.observe(el);
  }
  // 話題の点数を取りに行くべき要素か: 話題が入・点数はあるが話題の点数が無い・今の点数では隠れていない（隠れている要素は、話題が隠す向きにしか働かないので聞かない）。
  // 話題の依頼が失敗し続ける文で回らないよう、1 つの要素につき JEV_PAGE_TRIES 回まで
  function lacksTopics(st) {
    if (!needTopics() || !st.sent || !st.scores || st.scores.topics || verdict(st.scores, headOf(st), st).hide) return false;
    if (st.tqGen !== topicGen) { st.tqGen = topicGen; st.tq = 0; }
    return (st.tq = (st.tq || 0) + 1) <= globalThis.JEV_PAGE_TRIES;
  }
  // 話題の点数を取りに行く。ページの覚え書きに話題なしの答えが残っていると、聞き直しがそこに当たって背景へ届かない（空回り）ので、その答えは捨てる。
  // 同じ文の別の要素が既に話題の点数を取っていれば、それを使う
  function reaskTopics(el, st) {
    const k = ckey(st.text, kindOf(st.opt)), c = scoreCache.get(k);
    if (c && c.topics) { st.scores = c; apply(el); return false; }
    scoreCache.delete(k); requeue(el, st); return true;
  }
  // 入のあいだは設定が変わるたびに見る（入にした時点で隠れていて話題を聞かなかった要素が、強さの変更などで隠れなくなったら聞く）。
  // refresh が表示を塗り直したあとに呼ぶ（表示に戻った要素は箱があるので、画面の近くに来たときだけ聞く）
  function askTopics() {
    if (!needTopics()) return;
    for (const el of [...scored]) { const st = state.get(el); if (st && el.isConnected && lacksTopics(st)) reaskTopics(el, st); }
  }
  function syncTopics() { // 要るようになったら、話題の点数を持っていない答えを聞き直す（3 問は背景の覚え書きから返る）
    const nt = needTopics(), was = topicNeed;
    topicNeed = nt;
    if (!nt || was) return false;
    scoreCache.clear();
    topicGen++; // 切 → 入: 話題の聞き直しの回数を数え直す（聞き直し自体は refresh の askTopics）
    return true;
  }
  // 経路が変わったら（キーを入れた・消した）、違う組の点数を持つ要素を聞き直す（1 ページに 2 つの組の点数を混ぜたままにしない）
  function syncRoute() {
    const q = routeSig(), was = routeQv; // 経路・チェック「冗談を表示させやすくする」が変わったか（種類ごとの版は経路で一緒に変わる）
    routeQv = q;
    if (!was || q === was) return false;
    scoreCache.clear();
    routeGen++; pending.clear(); // 返事待ちの依頼に、変わったあとの要素を相乗りさせない
    for (const el of [...scored]) {
      const st = state.get(el);
      if (!st || !st.scores || (st.scores.qv === curQv(kindOf(st.opt)) && st.scores.qv !== 'custom') || !el.isConnected) continue; // カスタムの問いは、書き換えた問いで聞き直す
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
  // ミュート・許可の語・YouTube 煽りタイトルで止めていた要素の見直し（refresh と、外して付け直された要素の track から呼ぶ）。戻り値 true = 判定に回した
  function recheckWords(el, st) {
    if (st.scores) return false;
    const ws = stopOf(st.full || st.text) || {};
    const cb = clickbaitHit(st);
    const sp = localSpamHit(st);
    if (!((st.mute && !ws.mute) || (st.clickbait && !cb) || (st.spam && !sp) || (st.allow && !ws.allow))) return false; // 止めた理由がもう当たらない
    st.mute = ''; st.clickbait = false; st.spam = false; st.allow = '';
    if (muted(el, st)) return false; // もう一方の条件に当たる
    if (!st.text) { untrack(el); return true; } // 足切りに当たった文: 判定には回さない。状態ごと手放す（語を戻したら、次の走査で新しく追い直して隠す）
    const c = scoreCache.get(ckey(st.text, kindOf(st.opt)));
    if (c) { st.scores = c; return false; }
    scored.delete(el); unhide(el);
    requeue(el, st);
    return true;
  }
  function refresh() {
    cfgGen++;
    prune();
    const routeNew = syncRoute();
    const topicsNew = syncTopics();
    const nwNew = syncNw(); // || の近道で飛ばさない（査読の直し）
    const mk = (settings.mute || []).join('\n') + '\u0000' + (settings.allow || []).join('\n') + '\u0000' + (settings.ytClickbait ? (settings.threshold <= 0.4 ? 'strict' : 'normal') : 'off') + '\u0000' + (settings.excludeAccounts || []).join(','), wordsNew = mk !== muteKey, muteChanged = wordsNew || topicsNew || routeNew || nwNew;
    if (mk !== muteKey || muteChanged) for (const el of [...scored]) { const st = state.get(el); if (st) recheckWords(el, st); } // ミュート・許可・煽りタイトル・除外チャンネルから外した要素は、ふつうの判定へ戻す
    muteKey = mk;
    if (wordsNew && watcher) { watcher.stop(); watcher = null; } // 語が変わった: 汎用検出を全体から読み直す（足切りに当たって追っていなかったかたまりにも、新しいミュートの語を当てる）。下の syncGeneric が作り直す
    if (wordsNew && site) scanSite();
    lastActiveNav = active();
    syncMark();
    for (const el of scored) apply(el);
    askTopics();
    if (!active()) {
      for (const el of document.querySelectorAll('[data-jevh]')) unhide(el);
    } else {
      if (pt.failFatal) Object.assign(pt, { state: 'idle', failN: 0, failAt: 0, failFatal: false }); // オフ・上限で断られた種類の依頼も、設定が変わったら（日付が変わったら）数え直す
      else if (pt.state === 'done' && pt.failAt) Object.assign(pt, { state: 'idle', failN: 0, failAt: 0 }); // P-1R: 失敗の回数も数え直す（前は JEV_PAGE_TRIES 回に届いたら、設定・キーを変えても聞き直さなかった） // 休み・失敗で待っている種類の依頼も、設定が変わったら（キーを入れた等）すぐ聞き直す。失敗の回数はそのまま（まだ休み中なら、次の断りが今の残り時間で控え直す）
      rearm(true);
      releaseGated(); // P-1: 設定・キーが変わった（種類を聞き直すことがある）。止めていた要素も見直す
      startSite(); scanSite();
    }
    syncGeneric();
    announce();
    if (due.size) kick();
    if (site && site.nico && isTop) {
      const on = nicoOn();
      if (routeNew) { nico.tokens = NICO.perPage; nico.tokenAt = Date.now(); } // 経路が変わった（本人がキーを入れた・消した）: 同じ動画を新しい組で聞き直すので、歯止めに前の分を数えない
      if (on && (!wasNico || nico.queue.length || nico.stopped || muteChanged)) window.postMessage({ jev: 'hello' }, location.origin); // 取り直して続きから（経路が変わったときも）
      else nicoPostBlock();
      wasNico = on;
    }
    if (host === 'live.nicovideo.jp' && isTop) nicoLivePostBlock();
  }

  // 目隠しの規則（content.css）は、この文書で動いているとき（同意済み・有効・除外でない）だけ効かせる。規則は documentElement の印 data-jevon の下に限ってある。
  // シャドウ DOM に入れる写し（generic.js）も、動いていないあいだは空にする。同意の前・オフ・除外のページで、ページが自分で付けた属性に規則が効かないように
  let marked = false;
  function syncMark() {
    const on = active(), de = document.documentElement;
    marked = on;
    if (de && on !== de.hasAttribute('data-jevon')) { if (on) de.setAttribute('data-jevon', ''); else de.removeAttribute('data-jevon'); }
    G.setOn(on);
    if (on) watchMark();
  }
  // 動いているあいだに印が消えたら付け直す（html の属性を入れ替えるページ〔Astro の画面の中の移動など〕・印を消すページ）。
  // html ごと作り直されたら、新しい html に印を付け、汎用検出と対応サイトの見張りも新しい html で作り直す
  let markObs = null, markRoot = null;
  function watchMark() {
    if (markObs) return;
    markObs = new MutationObserver(() => {
      const de = document.documentElement;
      if (!de) return;
      if (de !== markRoot) {
        markRoot = de; markObs.observe(de, { attributes: true, attributeFilter: ['data-jevon'] });
        if (watcher) { watcher.stop(); watcher = null; syncGeneric(); }
        if (siteObserver) { siteObserver.disconnect(); siteObserver = null; clearTimeout(siteTimer); siteTimer = null; startSite(); }
      }
      if (marked && !de.hasAttribute('data-jevon')) de.setAttribute('data-jevon', '');
    });
    markRoot = document.documentElement;
    markObs.observe(document, { childList: true });
    if (markRoot) markObs.observe(markRoot, { attributes: true, attributeFilter: ['data-jevon'] });
  }
  // 押した所のたたんだ要素。札の上をカード全体を覆うリンクが覆っていても、札の場所なら開く側に取る。
  // 覆いのリンクとみなすのは、固定（fixed・sticky）でなく、親が body・html・main でなく、その親がたたんだ要素を含み、リンクの箱がたたんだ要素の箱を覆うときだけ。
  // 固定のヘッダー・「上へ」のリンク・アプリの入れ物の直下に浮いた小さなリンクなど、別の所のリンクが重なっているだけなら取らない。
  // 疑似要素（::after・::before）を絶対配置して覆う作り（Bootstrap の stretched-link など）では、リンクの親と箱の代わりに、疑似要素の位置の基準になる祖先（最も近い、position が static でない祖先）で見る
  const coverOf = (a) => {
    if (getComputedStyle(a).position === 'static') {
      for (const p of ['::after', '::before']) {
        const ps = getComputedStyle(a, p);
        if (ps.position !== 'absolute' || !ps.content || ps.content === 'none' || ps.content === 'normal') continue;
        let c = a.parentElement;
        while (c && getComputedStyle(c).position === 'static') c = c.parentElement;
        return c && !/^(body|html|main)$/.test(c.localName) ? { box: c, rect: c.getBoundingClientRect() } : null;
      }
    }
    return /^(body|html|main)$/.test(a.parentElement.localName) ? null : { box: a.parentElement, rect: a.getBoundingClientRect() };
  };
  function collapsedAt(e, t) {
    const el = t instanceof Element && t.closest('[data-jevk], [data-jevh="collapse"]');
    if (el) return el.getAttribute('data-jevh') === 'collapse' && state.get(el) ? el : null; // 残してある入れ子の返信の中のクリックはサイトに任せる
    const a = t instanceof Element && t.closest('a[href]');
    if (!a || !a.parentElement || typeof e.clientX !== 'number' || !document.elementsFromPoint) return null;
    if (/^(fixed|sticky)$/.test(getComputedStyle(a).position)) return null;
    const cv = coverOf(a);
    if (!cv) return null;
    for (const x of document.elementsFromPoint(e.clientX, e.clientY)) {
      if (x.hasAttribute('data-jevk')) return null;
      if (x.getAttribute('data-jevh') !== 'collapse' || !state.get(x)) continue;
      if (!cv.box.contains(x)) return null;
      const ar = cv.rect, xr = x.getBoundingClientRect();
      return ar.left <= xr.left + 2 && ar.top <= xr.top + 2 && ar.right >= xr.right - 2 && ar.bottom >= xr.bottom - 2 ? x : null;
    }
    return null;
  }
  let opened = null; // 開いたばかりの要素と時刻（ダブルクリックの 2 回目を、開いた投稿の中のリンクへ渡さない）
  function revealCollapsed(el) {
    const st = state.get(el);
    if (!st) return;
    opened = { el, at: Date.now() };
    revealed.add(idOf(st));
    apply(el);
    // 同じ文を持つ隣の行（カクヨムの本文のかたまり）も一緒に開く
    if (el.parentElement) for (const sib of el.parentElement.children) { const s2 = sib !== el && state.get(sib); if (s2 && idOf(s2) === idOf(st)) apply(sib); }
    if (site && site.nico && isTop) nicoPostBlock();
    if (host === 'live.nicovideo.jp' && isTop) nicoLivePostBlock();
  }
  // たたんだ行のクリックで開く（サイト側のクリック処理には渡さない）。動いている文書で、itoyomi が隠した要素のときだけ（ページが自分で付けた属性のクリックには触らない）
  document.addEventListener('click', (e) => {
    if (!marked) return;
    const t = e.composedPath ? e.composedPath()[0] : e.target;
    if (opened && e.detail >= 2 && Date.now() - opened.at < 800 && opened.el.isConnected) { // 開いた直後の、同じ場所のダブルクリックの 2 回目
      const r = opened.el.getBoundingClientRect();
      if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) { e.preventDefault(); e.stopImmediatePropagation(); return; }
    }
    const el = collapsedAt(e, t);
    if (!el) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    revealCollapsed(el);
  }, true);
  // キーボード操作（Tab でフォーカスしたたたんだ行を Enter / Space で開く。入れ子の返信の中の操作には触らない）
  document.addEventListener('keydown', (e) => {
    if (!marked || (e.key !== 'Enter' && e.key !== ' ')) return;
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const t = e.composedPath ? e.composedPath()[0] : e.target;
    if (!(t instanceof Element) || t.getAttribute('data-jevh') !== 'collapse' || !state.get(t)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    revealCollapsed(t);
  }, true);

  const merge = (s) => {
    const acc = globalThis.jevExcludeAccounts((s || {}).excludeAccounts);
    return { ...DEFAULTS, ...(s || {}), cats: globalThis.jevCats((s || {}).cats), exclude: globalThis.jevExclude(s), excludeAccounts: acc, excludeAccountNames: globalThis.jevExcludeAccountNames((s || {}).excludeAccountNames, acc), sites: globalThis.jevSites(s), threshold: globalThis.jevThreshold(s), mode: globalThis.jevMode(s), ytClickbait: globalThis.jevYtClickbait((s || {}).ytClickbait), generic: globalThis.jevScopeAll(s), mute: globalThis.jevMuteWords((s || {}).mute), allow: globalThis.jevAllowWords((s || {}).allow), notAttack: globalThis.jevNotAttackWords((s || {}).notAttack), topics: globalThis.jevTopicSet((s || {}).topics), customQuestions: globalThis.jevCustomQuestions((s || {}).customQuestions) };
  };
  // キーは読まない。キーの有無の印（hasKey）だけ読む: 背景の答えの札（カスタムの問い）と、キーを入れた・消したあとの聞き直しに要る
  chrome.storage.local.get(['settings', 'hasKey']).then((s) => {
    hasKey = s.hasKey === true;
    settings = merge(s.settings);
    if (!site && !hostIsPrivate && document.querySelector('#mastodon[data-props], #mastodon.app-holder')) site = { rules: MASTODON }; // Mastodon はホストが無数にあるので画面で見分ける（アプリの入れ物だけ。見出しやリンクの id="mastodon" は相手にしない）
    wasNico = nicoOn(); muteKey = (settings.mute || []).join('\n') + '\u0000' + (settings.allow || []).join('\n') + '\u0000' + (settings.ytClickbait ? (settings.threshold <= 0.4 ? 'strict' : 'normal') : 'off') + '\u0000' + (settings.excludeAccounts || []).join(','); topicNeed = needTopics(); routeQv = routeSig(); nwSig = JSON.stringify(settings.notAttack || []); lastActiveNav = active();
    syncMark();
    startSite(); syncGeneric(); startNico();
    // 札で使う文は、起動の時に 1 回引いて覚えておく（拡張機能を読み込み直したあとの古いタブでは getMessage が投げるため）
    for (const k of ['label_mute', 'label_clickbait', 'label_jev', 'label_topicHide', 'label_topicStrict', 'pluralLocale']) globalThis.jevT(k);
    for (const [qv, q] of Object.entries(globalThis.JEV_QSETS)) for (const k of q.keys) globalThis.jevCatName(qv, k);
    for (const [k] of globalThis.JEV_TOPICS) globalThis.jevTopicLabel(k);
    if (!isTop && !ficBodyNow()) { frameUntil = Date.now() + PT_WAIT; send({ type: 'pagetypeOf' }).then((r) => { if (r && r.kind && !framePt) { framePt = { kind: r.kind, pt: r.pt, ps: null }; syncKinds(); } kick(); }); }
    booted = true; announce(true);
  });
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local') return;
    if (ch.hasKey) hasKey = ch.hasKey.newValue === true;
    if (ch.settings) settings = merge(ch.settings.newValue);
    if (ch.settings || ch.hasKey || ch.keyRev || ch.apiKey) refresh(); // キーを入れた・消した・入れ替えたときも、止まっていた要素を聞き直す（rearm(true)）。キーは storage に無いので、保存の回数（keyRev）の変化で知る（入れ物が使えない移し替え前の状態だけは、今までどおり apiKey の変化）
  });
})();
