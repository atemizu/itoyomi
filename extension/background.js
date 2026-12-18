import { TOPIC_VERSION, PAGE_VERSION, PAGE_KEYS, parsePage, qvOf, TOPICS, parseTopics, RELAY_DAILY_CAP, mergeSettings, parseAnswers, routeOf, providerOf, buildFetch, buildGateFetch, parseGateAnswers, GATE_MAX_BATCH, GATE_MAX_ITEM_CHARS, jevGateThreshold, newInstallId, relayFailure, budgetOf, relayDay, RELAY_MODEL, clipText, isDefaultQuestions, redactSecrets, SECRET_MARK } from './jev.js';

const CACHE_MAX = 12000; // 話題の答えやニコニコの視聴ページの組ごとの答えも同じ入れ物に別の鍵で入るので、多めに持つ
const CONCURRENCY = 6;
const TIMEOUT_MS = 10000; // 応答の本文を読み終えるまで
const RETRIES = 2; // 408/429/5xx と通信の失敗だけ、間を空けて
const QUEUE_MAX = 500; // 画面の投稿の順番待ち
const QUEUE_LOW_MAX = 1500; // チャット・流れるコメントの順番待ち
const QUEUE_PER_TAB = 30, QUEUE_LOW_PER_TAB = 60; // 1 つのタブが共有の順番待ちに入れる数。ほかのタブが並んでいるときだけ効かせる（並んでいなければ、ふつうのページの一斉の送信をそのまま並べる）
const LOW_SHARE = 0.5; // 急がないものは 1 日の上限の半分まで

let ready = null;
let settings = mergeSettings();
let apiKey = '';
let keyProvider = ''; // 保存した API キーに対応するプロバイダ（他プロバイダへの誤送信防止: H-4）
let installId = ''; // 無料枠の中継に名乗る乱数（この拡張機能の入れ直しで変わる）
let budget = null; // 無料枠の今日の残り（0〜1）。まだ聞いていなければ null
let cache = new Map(); // key -> 点数（組の鍵の並び。直接 = attack・manip・wrap〔流れるコメント・配信のチャットは vp も〕/ 中継 = attack・divisive・quarrel）か、話題の点数（挿入順 = 古い順）
let stats = null;
let lastModel = '';
const inflight = new Map(); // key -> Promise
// 共有の順番待ち: タブごとに並べ、取り出すときはタブを順番に回す（1 つのタブが詰めても、ほかのタブが先に進める）
class FairQueue {
  constructor() { this.m = new Map(); this.n = 0; }
  count(k) { const a = this.m.get(k); return a ? a.length : 0; }
  push(k, r) { let a = this.m.get(k); if (!a) this.m.set(k, a = []); a.push(r); this.n++; }
  shift() { for (const [k, a] of this.m) { const r = a.shift(); this.m.delete(k); if (a.length) this.m.set(k, a); this.n--; return r; } return null; } // 取り出したタブは列の後ろへ回す
  others(k) { return this.n - this.count(k); } // ほかのタブが並べている数
  evict(k) { // いっぱいのとき: k より多く並べているタブのうち、いちばん多いタブの最後の 1 件を外して返す（無ければ null）
    let big = null, bn = this.count(k);
    for (const [t, a] of this.m) if (t !== k && a.length > bn) { big = t; bn = a.length; }
    if (big === null) return null;
    const a = this.m.get(big), r = a.pop(); if (!a.length) this.m.delete(big); this.n--; return r;
  }
}
const waiting = new FairQueue(); // 画面の投稿
const waitingLow = new FairQueue(); // 数が多くて急がないもの
let active = 0;
let pausedUntil = 0;
let pauseMsg = ''; // 休んでいる理由（休みのあいだポップアップに出す）
let failStreak = 0;
let rejectStreak = 0;
let saveTimer = null;
// ---- タブごとの状態: このページで動いているか・読み込んでからの件数 ----
// tabs: タブの番号 -> { doc: トップの文書の ID, state: ページが名乗った状態, seen: 調べた文, hid: 隠した文, stale: 拡張機能の更新で切れた }
// service worker が止まっても残るよう storage.session に置く。拡張機能の更新をまたぐ分（どのタブに入っていたか）だけ storage.local の tabIds に置く。
let tabs = new Map();
let stop = null; // その日のうちは戻らない休み { kind, msg, day, rday }（1 日の上限は件数から分かるので、ここには入れない）
let tabTimer = null, markNow = null;
// 10〜60 分の休み（キーが通らない・残高不足・無料枠が利用できない・中継が受け付けない）も「休」に入れる（kind: 'soft'）。
// こちらは一時的: 休みの時間が過ぎたら印を外し、次の問い合わせで確かめ直す（だめなら、また休む）

const today = () => new Date().toLocaleDateString('sv');
// 手元の日付が変わったら作り直す。ただし無料枠の件数（relayDay・relayCalls・relayTok）は中継と同じ区切り（日本時間の午前 9 時）なので、
// 無料枠の日付が同じあいだは引き継ぐ（手元の 0 時に 0 へ戻さない）
const freshStats = (old) => {
  const s = { day: today(), calls: 0, inTok: 0, hidden: 0, errors: 0, lastError: '', keyCalls: 0, keyTok: 0 };
  if (old && old.relayDay === relayDay()) Object.assign(s, { relayDay: old.relayDay, relayCalls: Number(old.relayCalls) || 0, relayTok: Number(old.relayTok) || 0 });
  return s;
};

// ---- 判定の覚え書きは IndexedDB に（storage に置くと、書くたびに全タブへ中身ごと通知が飛ぶ） ----
// v2: keyPath: 'k' に変更し、起動時の全件 getAll() を廃止。メモリ LRU + ミス時のみオンデマンド get(k) で SW 復帰遅延をゼロにする
const CACHE_OPEN_MS = 3000, CACHE_RETRY_MS = 60e3, MEM_CACHE_MAX = 2000;
let dbp = null, dbDownUntil = 0, cacheWrites = 0;
function db() {
  if (!dbp) {
    if (Date.now() < dbDownUntil) return Promise.reject(new Error('cache-down'));
    dbp = new Promise((res, rej) => {
      let late = false;
      const timer = setTimeout(() => { late = true; dbDownUntil = Date.now() + CACHE_RETRY_MS; rej(new Error('cache-open-timeout')); }, CACHE_OPEN_MS);
      const r = indexedDB.open('jev-cache', 2);
      r.onupgradeneeded = () => {
        const d = r.result;
        if (d.objectStoreNames.contains('scores')) d.deleteObjectStore('scores');
        d.createObjectStore('scores', { keyPath: 'k' });
      };
      r.onsuccess = () => {
        const d = r.result;
        if (late) { try { d.close(); } catch {} return; } // 時間切れのあとに開いた接続は使わずに閉じる（次の呼び出しが開き直す）
        clearTimeout(timer);
        d.onclose = () => { dbp = null; }; // ブラウザの側で閉じられた・作り直された接続を持ち続けない
        d.onversionchange = () => { d.close(); dbp = null; };
        res(d);
      };
      r.onerror = () => { clearTimeout(timer); rej(r.error); };
    });
    dbp.catch(() => { dbp = null; });
  }
  return dbp;
}
const tx = (mode, fn, again = true) => db().then((d) => new Promise((res, rej) => {
  let t;
  try { t = d.transaction('scores', mode); } catch (e) { dbp = null; if (again) res(tx(mode, fn, false)); else rej(e); return; } // 閉じた接続: 開き直して 1 回だけ
  const out = fn(t.objectStore('scores'));
  t.oncomplete = () => res(out && out.result);
  t.onerror = t.onabort = () => rej(t.error);
})).catch(() => undefined);
function memSet(k, s) {
  if (cache.has(k)) cache.delete(k);
  cache.set(k, s);
  if (cache.size > MEM_CACHE_MAX) cache.delete(cache.keys().next().value);
}
function cacheLoad() { return Promise.resolve(); }
async function cacheGet(k) {
  if (cache.has(k)) { const s = cache.get(k); memSet(k, s); return s; }
  const row = await tx('readonly', (st) => st.get(k));
  if (row && row.s) { memSet(k, row.s); return row.s; }
  return undefined;
}
function cachePrune() {
  tx('readonly', (st) => st.count()).then((n) => {
    if (!(n > CACHE_MAX * 1.25)) return;
    tx('readonly', (st) => st.getAll()).then((rows) => {
      if (!Array.isArray(rows) || rows.length <= CACHE_MAX) return;
      rows.sort((a, b) => (a.ts || 0) - (b.ts || 0));
      const drop = rows.slice(0, rows.length - CACHE_MAX);
      tx('readwrite', (st) => { for (const r of drop) st.delete(r.k); });
    });
  });
}
function cachePut(k, s, keep = true) { // keep = 入れ物（IndexedDB）にも残す。シークレットのタブの答えは手元の写しだけ
  memSet(k, s);
  if (keep) {
    tx('readwrite', (st) => { st.put({ k, s, ts: Date.now() }); });
    if (++cacheWrites >= 200) { cacheWrites = 0; cachePrune(); }
  }
}
function cacheClear() {
  cache.clear();
  thumbCache.clear();
  return tx('readwrite', (s) => { s.clear(); });
}

// ---- API キーと乱数 ID は、拡張機能のオリジンの IndexedDB に（storage.local は、どのページの content script からも読み書きでき、変わるたびに全部の枠へ中身ごと知らせが飛ぶ） ----
// storage.local に置くのは、キーの有無（hasKey）と、キーを保存した回数（keyRev。ページ側の聞き直しの合図。あれば「移し替え済み」の印も兼ねる）だけ。
// 鍵 'moved' = 前の版の storage.local から移し終えた印。移し終えたあとは、storage.local に書かれたキー・ID は使わずに消す（ページ側から書き換えられる場所なので）
const SECRET_OPEN_MS = 3000, SECRET_READ_MS = 5000;
let sdbp = null;
let keyRevMine = null; // この service worker が書いた keyRev（自分の知らせでは読み直さない。入れ物に書けなかったときに、手元のキーを古い値へ戻さない）
let secretWait = false; // 移し替え済みなのに秘密の入れ物が読めない（開くのが止まった等）: キーも ID も分からないので、読めるまで送らない（中継へ回さない・新しい ID を作らない）
let keyLost = false; // 移し替え済みでキーを入れていたのに、入れ物が空（消された）: 知らせずに無料枠へ切り替えず、キーを入れ直すか消すまで送らない
let legacyMode = false; // 入れ物が使えず、移し替えの前（storage.local にキー）: 保存も今までどおり storage.local（入れ物に書けたら移し終える）
let secretsMoved = false; // 入れ物に移し終えたと分かっている（ページ側から keyRev を消されたら書き戻す）
let hadKey = false; // 起動した時点の hasKey（入れ物が空になったときに、キーを入れていた人かを見分ける）
let pendingFailed = false; // 保留したキーを書こうとして失敗した（入れ物は読めるが書けない。ポップアップに失敗を出す）
let pendingKey = null; // secretWait のあいだに保存されたキー（まだ入れ物に書けていない新しい値。読めたら、入れ物の古いキーで上書きせずにこれを書く）。storage.session にも置く（content script からは読めない）
function sdb() {
  if (!sdbp) {
    sdbp = new Promise((res, rej) => {
      let late = false;
      const timer = setTimeout(() => { late = true; rej(new Error('secret-open-timeout')); }, SECRET_OPEN_MS);
      const r = indexedDB.open('jev-secret', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => {
        const d = r.result;
        if (late) { try { d.close(); } catch {} return; }
        clearTimeout(timer);
        d.onclose = () => { sdbp = null; };
        d.onversionchange = () => { d.close(); sdbp = null; };
        res(d);
      };
      r.onerror = () => { clearTimeout(timer); rej(r.error); };
    });
    sdbp.catch(() => { sdbp = null; });
  }
  return sdbp;
}
// 読む: { apiKey, installId, moved }。開けない・読めない・時間切れは null
function secretRead() {
  let timer = null;
  const read = sdb().then((d) => new Promise((res) => {
    const t = d.transaction('kv', 'readonly'), s = t.objectStore('kv'), out = {};
    for (const k of ['apiKey', 'installId', 'moved']) { const q = s.get(k); q.onsuccess = () => { if (q.result !== undefined) out[k] = q.result; }; }
    t.oncomplete = () => res(out); t.onerror = t.onabort = () => res(null);
  })).catch(() => null);
  return Promise.race([read, new Promise((r) => { timer = setTimeout(() => r(null), SECRET_READ_MS); })]).finally(() => clearTimeout(timer));
}
// まとめて 1 つの取引で書く。書けたら true
const secretWrite = (o) => sdb().then((d) => new Promise((res) => {
  const t = d.transaction('kv', 'readwrite'), s = t.objectStore('kv');
  for (const [k, v] of Object.entries(o)) s.put(v, k);
  t.oncomplete = () => res(true); t.onerror = t.onabort = () => res(false);
})).catch(() => false);
const validId = (v) => (/^[0-9a-f]{32}$/.test(v || '') ? v : '');
// 移し替え済みの入れ物の中身を使う（読めなかったときの聞き直しと、keyRev の知らせのあとにも呼ぶ）
function useSecrets(sec) {
  apiKey = typeof sec.apiKey === 'string' ? sec.apiKey : '';
  installId = validId(sec.installId);
  if (!installId) { installId = newInstallId(); secretWrite({ installId }); }
}
function secretRetry() { // 30 秒ごとに読み直す
  setTimeout(() => secretRead().then(async (sec) => {
    if (!sec) { secretRetry(); return; }
    if (sec.moved) { useSecrets(sec); secretsMoved = true; }
    else if (hadKey) { apiKey = ''; installId = newInstallId(); keyLost = true; } // 入れ物が空（消された）で、キーを入れていた: 知らせずに無料枠へ切り替えない
    else { apiKey = ''; installId = newInstallId(); if (await secretWrite({ apiKey, installId, moved: 1 })) secretsMoved = true; } // キーの無い人は新しく始める（乱数 ID は変わる）
    // 待つあいだに保存されたキーは、書き終えるまで送らない（入れ物の古いキーで送らない）。書けなければ待ったまま読み直しを掛け直す
    if (pendingKey !== null) { if (!(await applyPending())) { pendingFailed = true; secretRetry(); } mark(); return; }
    secretWait = false;
    if (!keyLost) chrome.storage.local.set({ hasKey: !!apiKey });
    mark();
  }), 30e3);
}
// 保存し終えた: storage.local に有無と保存の回数を書く（ページ側は keyRev の変化で聞き直す）。休み・失敗の数を戻す
async function keySaved(v) {
  apiKey = v; keyProvider = v ? providerOf(settings.model) : ''; keyLost = false; legacyMode = false; secretsMoved = true; secretWait = false; pendingFailed = false;
  chrome.storage.local.remove(['apiKey', 'installId']);
  const { keyRev } = await chrome.storage.local.get('keyRev');
  keyRevMine = (Number(keyRev) || 0) + 1;
  await chrome.storage.local.set({ hasKey: !!v, keyProvider, keyRev: keyRevMine });
  keyReset();
}
// secretWait のあいだに保存されたキーを、入れ物が読めるようになってから書く
async function applyPending() {
  for (;;) {
    const v = pendingKey;
    if (!(await secretWrite({ apiKey: v, ...(installId ? { installId } : {}), moved: 1 }))) return false;
    if (pendingKey !== v) continue; // 書いているあいだに新しい保存が来た: 新しい値でもう一度書く（書き終えるまで secretWait のまま送らない）
    pendingKey = null; chrome.storage.session.remove('pendingKey').catch(() => {});
    await keySaved(v);
    return true;
  }
}

function load() {
  if (!ready) {
    ready = Promise.all([
      chrome.storage.local.get(['settings', 'apiKey', 'hasKey', 'stats', 'lastModel', 'cache', 'installId', 'keyRev']),
      chrome.storage.session.get(['pausedUntil', 'pauseMsg', 'budget', 'budgetDay', 'tabs', 'stop', 'tabPt', 'pendingKey', 'latMs']).catch(() => ({})),
      cacheLoad(),
      secretRead(),
    ]).then(([s, ses, , sec]) => {
      settings = mergeSettings(s.settings);
      // 前の版で「編集せずに保存」した既定と同じ中身の問いは、保存値も既定（null）に書き戻す（ページ側は storage の変化で聞き直す）
      if (s.settings && isDefaultQuestions(s.settings.customQuestions)) chrome.storage.local.get('settings').then((c) => { if (c.settings && isDefaultQuestions(c.settings.customQuestions)) chrome.storage.local.set({ settings: { ...c.settings, customQuestions: null } }); }); // 書く直前に読み直す（読み込みを待つあいだに保存された設定を、古い写しで上書きしない）
      const legacy = 'apiKey' in s || 'installId' in s;
      hadKey = s.hasKey === true;
      pendingKey = ses && typeof ses.pendingKey === 'string' ? ses.pendingKey : null;
      if (ses && typeof ses.latMs === 'number' && ses.latMs >= 50 && ses.latMs <= 10000) latMs = latSaved = ses.latMs; // 前の起動で測った応答の速さ
      if (sec && sec.moved) { // 移し替え済み: 入れ物の値だけを使う。storage.local に後から書かれたキー・ID は使わずに消す
        useSecrets(sec); secretsMoved = true;
        if (legacy) chrome.storage.local.remove(['apiKey', 'installId']);
        if (!('keyRev' in s)) { keyRevMine = 0; chrome.storage.local.set({ keyRev: 0 }); } // 移し替え済みの印がページ側から消されていたら書き戻す（入れ物が開かない起動で storage.local のキーを使わせない）
        if (pendingKey !== null) { secretWait = true; applyPending().then((ok) => { if (!ok) { pendingFailed = true; secretRetry(); } mark(); }); } // 前の起動の secretWait のあいだに保存されたキー: 書き終えるまで送らない（古いキーで送らない）
      } else if (sec && 'keyRev' in s) { // 移し替え済みなのに入れ物が空（消された）。storage.local のキー・ID は使わない（ページ側から書ける場所なので）
        installId = newInstallId();
        if (legacy) chrome.storage.local.remove(['apiKey', 'installId']);
        if (hadKey) { apiKey = ''; keyLost = true; if (pendingKey !== null) applyPending().then((ok) => { if (!ok) pendingFailed = true; mark(); }); } // キーを入れていた: 知らせずに無料枠へ切り替えず、キーを入れ直すか消すまで送らない
        else { apiKey = ''; secretWrite({ apiKey, installId, moved: 1 }).then((ok) => { if (ok) secretsMoved = true; }); } // キーの無い人は新しく始める（乱数 ID は変わる）
      } else if (sec) { // 前の版から上げた（か、入れたばかり）: storage.local の値を入れ物へ移し、書けたことを確かめてから keyRev を置いて storage.local から消す（失敗したら消さず、次の起動でまた移す）
        apiKey = s.apiKey || '';
        installId = validId(s.installId) || newInstallId();
        secretWrite({ apiKey, installId, moved: 1 }).then((ok) => { if (!ok) { legacyMode = true; return; } secretsMoved = true; keyRevMine = 0; chrome.storage.local.set({ keyRev: keyRevMine }); if (legacy) chrome.storage.local.remove(['apiKey', 'installId']); });
      } else if ('keyRev' in s) { // 移し替え済みなのに入れ物が読めない: 読めるまで送らない
        apiKey = ''; installId = ''; secretWait = true; secretRetry();
      } else { // 入れ物が使えない（移し替えの前）: 今までどおり storage.local（消さない）
        legacyMode = true;
        apiKey = s.apiKey || '';
        installId = validId(s.installId) || newInstallId();
        if (installId !== s.installId) chrome.storage.local.set({ installId });
      }
      if (!secretWait && !keyLost && s.hasKey !== !!apiKey) chrome.storage.local.set({ hasKey: !!apiKey }); // 前の版から上げたとき・書きそこねたとき
      stats = s.stats && s.stats.day === today() ? s.stats : freshStats(s.stats);
      // 前の版の形の stats（同じ日のうちに更新した）: 自分のキーの件数とトークンを、ここで 1 回だけ決める。
      // キーが無ければ 0（その日の件数は無料枠の分）。キーがあれば、その日の無料枠の件数・トークンが無いときだけ calls・inTok を引き継ぐ
      if (typeof stats.keyCalls !== 'number') {
        const relayToday = stats.relayDay === relayDay() && stats.relayCalls > 0;
        stats.keyCalls = apiKey && !relayToday ? Number(stats.calls) || 0 : 0;
        stats.keyTok = apiKey && !(stats.relayDay === relayDay() && stats.relayTok > 0) ? Number(stats.inTok) || 0 : 0;
        chrome.storage.local.set({ stats }); // すぐ保存する（決めたのは今のキーの有無で。次に起きたときに決め直さない）
      }
      lastModel = s.lastModel || '';
      pausedUntil = Number(ses && ses.pausedUntil) || 0;
      pauseMsg = (ses && ses.pauseMsg) || '';
      budget = ses && typeof ses.budget === 'number' && ses.budgetDay === relayDay() ? ses.budget : null;
      tabs = new Map(Object.entries((ses && ses.tabs) || {}).map(([k, v]) => [Number(k), v]));
      stop = (ses && ses.stop) || null;
      for (const [k, v] of Object.entries((ses && ses.tabPt) || {})) tabPt.set(Number(k), v); // service worker が止まる前に覚えた、タブごとのページの種類
      if (s.cache) chrome.storage.local.remove('cache'); // 1.x の置き場所の後始末
      badge();
    });
  }
  return ready;
}

chrome.storage.onChanged.addListener((ch, area) => {
  if (area !== 'local') return;
  // 眠っていた・起動の途中の service worker では、load() の読み出しがこの知らせより後に終わり、新しい値や休みの解除を古い値で打ち消すことがある。
  // load を待ってから当てる（同じ promise の then は付けた順に走るので、load の then のあとに走る）。比べる相手は知らせの古い値（眠っていたときは load が新しい値を読んでいるため）
  load().then(() => {
  if (ch.settings) {
    const prev = mergeSettings(ch.settings.oldValue), next = mergeSettings(ch.settings.newValue);
    const changed = next.model !== prev.model || next.dailyLimit !== prev.dailyLimit;
    if (next.model !== prev.model && apiKey) pause(0);
    const badgeChanged = next.badge !== prev.badge;
    settings = next;
    if (changed) { setStop(null); clearError(); }
    badge();
    if (badgeChanged) paintAll();
  }
  // キーを保存した（keyRev が変わった。キーそのものは storage には無い）: 入れ物から読み直し、休み・失敗の数を戻す（同じキーの保存でも、すぐ試し直す）
  if (ch.keyRev && ch.keyRev.newValue === undefined) { if (secretsMoved) { keyRevMine = Number(ch.keyRev.oldValue) || 0; chrome.storage.local.set({ keyRev: keyRevMine }); } } // 移し替え済みの印を消された: 書き戻す
  else if (ch.keyRev && !secretWait && ch.keyRev.newValue !== keyRevMine) secretRead().then((sec) => { if (sec && sec.moved) { useSecrets(sec); if (!ch.hasKey || ch.hasKey.newValue !== !!apiKey) chrome.storage.local.set({ hasKey: !!apiKey }); } keyReset(); });
  });
});
function keyReset() { pause(0); failStreak = 0; rejectStreak = 0; setStop(null); clearError(); mark(); }

// 名前は使う時に引く（getManifest().name は __MSG_ を置き換えないブラウザがある）
const NAME = () => (chrome.runtime.getManifest ? chrome.runtime.getManifest().short_name : '') || 'itoyomi';
// 失敗の文の値 → 例外（message は符号。返事を作る所で文にする）。前の版の文字列もそのまま持てる
const E = (m) => Object.assign(new Error(typeof m === 'string' ? m : m && m.code), { m });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const ICON = (p) => ({ 16: `icons/${p}16.png`, 32: `icons/${p}32.png`, 48: `icons/${p}48.png` });
const quiet = (p) => { if (p && p.catch) p.catch(() => {}); }; // 閉じたタブへの表示の失敗は黙って捨てる
// その日のうちは戻らない休み（1 日の上限・無料枠の上限・無料枠の終了）。休んでいなければ null
function longStop() {
  if (!stats) return null;
  if (secretWait) return { kind: 'key', msg: globalThis.jevM('err_keyWait') }; // キーの入れ物を読めるまで（アイコンとポップアップに出す）
  if (keyLost) return { kind: 'key', msg: globalThis.jevM('err_keyLost') };
  rollDay();
  const limit = dailyCap(), used = apiKey ? keyCalls() : relayCalls();
  if (used >= limit) return { kind: 'day', msg: apiKey ? globalThis.jevM('err_dayCapKey', [limit], limit) : globalThis.jevM('err_dayCapFree', [limit, globalThis.jevResetTime()], limit) };
  if (stop && stop.kind !== 'soft' && stop.rday !== relayDay()) setStop(null); // 無料枠の日付が変わった（日本時間の午前 9 時。手元の 0 時では外さない）。次の問い合わせで確かめ直す
  if (stop && stop.kind === 'soft' && Date.now() >= pausedUntil) setStop(null); // 一時的な休みが明けた
  return stop;
}
function setStop(v) {
  if (!v && !stop) return;
  stop = v ? { ...v, day: today(), rday: relayDay() } : null;
  chrome.storage.session.set({ stop }).catch(() => {});
}
// 全体の印（状態の値）: 同意の前 'consent'・オフ 'off'・長い休み 'pause'。タブ別の表示より優先する
const globalMark = () => (!globalThis.jevConsented(settings) ? 'consent' : !settings.enabled ? 'off' : longStop() ? 'pause' : '');
// バッジに出す文字（3 字以内）。「!」「OFF」はどの言語も同じ。休みの印は言語ごと（日本語は「休」）
const markText = (g) => (g === 'consent' ? '!' : g === 'off' ? 'OFF' : g === 'pause' ? globalThis.jevT('badgePause') || '休' : '');
function badge() { // 全体の表示（タブ別の値の無いタブに見える）
  const g = globalMark(), ls = g === 'pause' ? longStop() : null, moved = g !== markNow;
  markNow = g;
  quiet(chrome.action.setBadgeText({ text: markText(g) }));
  quiet(chrome.action.setBadgeBackgroundColor({ color: g === 'pause' ? '#c60' : '#888' }));
  const why = g === 'consent' ? globalThis.jevState('consent') : g === 'off' ? globalThis.jevState('off') : ls ? globalThis.jevT('restingPrefix', globalThis.jevMsg(ls.msg)) : globalThis.jevState('none');
  if (chrome.action.setTitle) quiet(chrome.action.setTitle({ title: globalThis.jevT('namePrefix', NAME(), why) }));
  if (moved) paintAll(); // 全体の印が変わった（オフ・休みの始まりと終わり）: タブ別の表示も合わせる
}
// 全体の印が変わっていたら、全体とタブ別の表示を塗り直す（休みの始まり・終わりも、問い合わせが来るたびに確かめる）
function mark() { if (globalMark() !== markNow) badge(); }
const fmtCount = (n) => (n < 1000 ? String(n) : n < 10000 ? `${Math.floor(n / 100) / 10}k` : n < 100000 ? `${Math.floor(n / 1000)}k` : '99k+');
// タブ 1 つの表示。優先は '!'・'OFF' ＞ ↻（読み込み直しが要る）＞ 休 ＞ 件数。
// タブ別のバッジがあると全体のバッジは見えない（空文字でも隠れる）ので、全体を見せたいときは text を省いて、タブ別の値を外す。
function paint(id) {
  const t = tabs.get(id);
  if (!t || !chrome.action.setIcon) return;
  const g = globalMark(), ls = g === 'pause' ? longStop() : null;
  const run = t.state === 'on' && !t.stale && !g;
  const ic = run ? 'icon' : 'grey';
  if (t.ic !== ic) { t.ic = ic; quiet(chrome.action.setIcon({ tabId: id, path: ICON(ic) })); } // 絵は変わったときだけ入れる（入れるたびに service worker が絵を読み直すため）
  const text = g === 'consent' || g === 'off' ? null : t.stale ? '↻' : g ? null : settings.badge && t.hid > 0 ? fmtCount(t.hid) : null;
  quiet(chrome.action.setBadgeText(text === null ? { tabId: id } : { tabId: id, text }));
  // タブ別の色は、文字を外しても残る。全体のバッジを見せるときは、全体と同じ色にそろえる（「休」が件数の色で出ないように）
  quiet(chrome.action.setBadgeBackgroundColor({ tabId: id, color: text === null ? (g === 'pause' ? '#c60' : '#888') : t.stale ? '#c60' : '#555' }));
  // 同じ状態なら、作るたびに同じ文字列になる（paintAll が「同じページか」の判定に使う）
  const why = t.stale ? globalThis.jevState('stale') : g === 'consent' ? globalThis.jevState('consent') : g === 'off' ? globalThis.jevState('off') : ls ? globalThis.jevT('restingPrefix', globalThis.jevMsg(ls.msg)) : globalThis.jevState(t.state);
  const n = t.hid ? globalThis.jevTn('tipHidden', t.hid, t.hid) : '';
  t.title = `${globalThis.jevT('namePrefix', NAME(), why)}${n}`;
  quiet(chrome.action.setTitle({ tabId: id, title: t.title }));
}
// 全部のタブを塗り直す。ただし、前に入れたタブ別のツールチップがもう無いタブは、別のページへ移っている（Chrome が読み込みのたびに消す）。
// そこに前のページの「動いている」・件数・↻ を塗り直さないよう、その行は捨てる（新しいページが名乗れば、また入る）。
function paintAll() {
  for (const [id, t] of tabs) {
    if (!t.title || !chrome.action.getTitle) { paint(id); continue; }
    const was = t.title; // 問い合わせた時点の題（答えを待つあいだに件数の知らせで t.title が変わることがある）
    chrome.action.getTitle({ tabId: id }).then((cur) => {
      if (tabs.get(id) !== t) return; // 待つあいだに名乗り直した
      if (cur === was || cur === t.title) paint(id); else { tabs.delete(id); tabsSoon(); idsSoon(); }
    }, () => { if (tabs.get(id) === t) { tabs.delete(id); tabsSoon(); idsSoon(); } }); // タブがもう無い
  }
}
function tabsSoon() { // 件数が動くたびに書かない
  if (tabTimer) return;
  tabTimer = setTimeout(() => { tabTimer = null; chrome.storage.session.set({ tabs: Object.fromEntries(tabs) }).catch(() => {}); }, 400);
}
let idsSaved = null;
// 起動した時点の一覧を先に読んでおく（更新の直後、新しく読み込まれたページの名乗りが一覧を書き換える前に）
const idsAtStart = chrome.storage.local.get('tabIds').catch(() => ({}));
function idsSoon() { // どのタブに入っていたか（拡張機能の更新のあと、読み込み直しの要るタブを見つけるため）。顔ぶれが変わったときだけ書く
  const ids = [...tabs.keys()].sort((a, b) => a - b), key = ids.join(',');
  if (key === idsSaved) return;
  idsSaved = key;
  chrome.storage.local.set({ tabIds: ids });
}
// 拡張機能の更新・再読み込みの直後: 前から開いていたタブのページは切れている（呼びかけても返事が無い）。印を付ける。
// 今の権限ではタブの URL が見えないので、「前に itoyomi が入っていた」と控えてあるタブだけを相手にする。
async function markStale() {
  await load();
  const { tabIds } = await idsAtStart;
  const open = new Set((await chrome.tabs.query({}).catch(() => [])).map((t) => t.id));
  for (const id of Array.isArray(tabIds) ? tabIds : []) {
    if (!open.has(id)) continue; // もう閉じた
    const r = await chrome.tabs.sendMessage(id, { type: 'ping' }).catch(() => null);
    if (r && r.ok) continue; // 新しいページがもう入っている
    tabs.set(id, { doc: '', state: 'none', seen: 0, hid: 0, stale: true });
    paint(id);
  }
  tabsSoon(); idsSoon();
}

function pause(ms, msg = '') { // msg は文の値（{ code, args }）
  pausedUntil = ms ? Date.now() + ms : 0;
  pauseMsg = ms ? msg : '';
  chrome.storage.session.set({ pausedUntil, pauseMsg }).catch(() => {});
}
function setBudget(b) {
  budget = b;
  chrome.storage.session.set({ budget, budgetDay: relayDay() }).catch(() => {});
}
const pausedMsg = () => (Date.now() < pausedUntil ? pauseMsg || stats.lastError || globalThis.jevM('err_paused') : ''); // 文の値（文にするのは返事を作る所）

function clearError() { // 直したあとに古い失敗の文言を出し続けない
  if (stats && stats.lastError) { stats.lastError = ''; saveSoon(); }
}

function saveSoon() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; chrome.storage.local.set({ stats }); }, 1500);
}

function rollDay() {
  if (stats.day !== today()) stats = freshStats(stats);
}

// 話題の判定を聞くか: 話題のどれかが入っているとき（無料枠でも自分のキーでも）
const topicsWanted = () => globalThis.jevTopicsOn(settings.topics); // 3.2.0 から無料枠でも（中継が話題の 7 問を聞く）。既定は全部 切なので聞かない
// 覚え書きの鍵。話題の答えは問いの組が違うので別の鍵（話題の版 T:TOPIC_VERSION を入れる。ページの種類は pageType で P:PAGE_VERSION）。
// 基本の組は、組の版（行の種類ごとに q5・q5n・q5l など。経路に依らない）を入れる。版が変わったら前の版の答えは使わない
// 攻撃とみなさない語が当たった文は、注を足した問いで聞くので、当たった語も鍵に入れる（当たらない文の鍵は前と同じ）
const activeCustom = (key) => (key && Array.isArray(settings.customQuestions) && settings.customQuestions.length ? settings.customQuestions : null);
const activeCustomTopics = (key) => (key && settings.customTopicQuestions ? settings.customTopicQuestions : null);
const activeCustomPages = (key) => (key && settings.customPageQuestions ? settings.customPageQuestions : null);

const PROMPT_REV = 'u15'; // 11,437件ログ監査反映（t14/g6・parseAnswers対称調停・jevYtTitleVerdict見出し保護修正）を入れたら上げて古いキャッシュを使わないようにする
const normCacheText = (t) => String(t).trim().replace(/[wｗ]{3,}$/g, 'ww').replace(/[!！]{2,}$/g, '!').replace(/[?？]{2,}$/g, '?');
const activeTopicKeys = () => TOPICS.filter((k) => settings.topics && settings.topics[k] === 'hide');
const activeBaseKeys = (key, kind, custom) => {
  if (custom) return custom.map((q) => q.key);
  const all = globalThis.jevQset(qvOf(key, kind, settings.model)).keys;
  if (!key) return all; // 中継経路は固定の組
  const filtered = all.filter((c) => settings.cats[c] !== false || (c === 'attack' && settings.cats.wrap !== false));
  return filtered.length ? filtered : all;
};
async function keyOf(text, topic = false, key = apiKey, kind = 'site', nw = [], keysSig = '', thumbTag = '') {
  const custom = !topic ? activeCustom(key) : null;
  const customT = topic === true ? activeCustomTopics(key) : null;
  const rev = `:${PROMPT_REV}`;
  const ver = topic ? (customT ? `CT:${JSON.stringify(customT)}` : `T:${TOPIC_VERSION}${rev}`) : custom ? `C:${JSON.stringify(custom)}` : `${qvOf(key, kind, settings.model)}${rev}`;
  const kpart = keysSig ? `K:${keysSig}\n` : '';
  const tpart = thumbTag ? `THUMB:${thumbTag}\n` : '';
  const data = new TextEncoder().encode(`${ver}\n${key ? settings.model : RELAY_MODEL}\n${kpart}${tpart}${nw.length ? `NW:${JSON.stringify(nw)}\n` : ''}${normCacheText(text)}`);
  const buf = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return [...buf.slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join(''); // 先頭 128 ビット
}

// YouTube サムネイル取得（mqdefault.jpg 320x180 ≈ +68 tok）＋ メモリ LRU キャッシュ（最大250件、シークレットタブ時はキャッシュ不使用）
const VALID_YT_VID = /^[A-Za-z0-9_-]{11}$/;
const THUMB_CACHE_MAX = 250;
const thumbCache = new Map();
async function fetchYtThumb(ytVid, inc = false) {
  if (!VALID_YT_VID.test(ytVid)) return null;
  if (!inc && thumbCache.has(ytVid)) {
    const v = thumbCache.get(ytVid);
    thumbCache.delete(ytVid); thumbCache.set(ytVid, v);
    return v;
  }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 4000);
  let out = null;
  try {
    const res = await fetch(`https://i.ytimg.com/vi/${ytVid}/mqdefault.jpg`, {
      credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', signal: ctl.signal,
    });
    if (res.ok) {
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (ct.startsWith('image/')) {
        const buf = await res.arrayBuffer();
        if (buf.byteLength > 0 && buf.byteLength <= 250 * 1024) {
          const bytes = new Uint8Array(buf);
          let bin = '';
          for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
          const mime = ct.split(';')[0].trim() || 'image/jpeg';
          out = `data:${mime};base64,${btoa(bin)}`;
        }
      }
    }
  } catch {} finally { clearTimeout(timer); }
  if (!inc) {
    thumbCache.set(ytVid, out);
    if (thumbCache.size > THUMB_CACHE_MAX) thumbCache.delete(thumbCache.keys().next().value);
  }
  return out;
}

class Stop extends Error { // 聞き直しても無駄な止まり方（キーなし・上限）
  constructor(m) { super(typeof m === 'string' ? m : m && m.code); this.m = m; this.fatal = true; }
}

function slot(low, tab) { // tab = 送り元のタブ（拡張機能のページは 'x'）
  if (active < CONCURRENCY) { active++; return Promise.resolve(); }
  const q = low ? waitingLow : waiting, k = typeof tab === 'number' ? tab : 'x';
  // いっぱいの断りは、送らずに断った印（gated）と休みの残りを付ける（ページ側は要素の失敗に数えず、まだ画面の近くにある要素だけ聞き直す）
  const full = () => Object.assign(E(globalThis.jevM('err_queueFull')), { gated: true, retryMs: 3000 });
  // 1 タブの数の上限は、ほかのタブが並んでいるときだけ（ほかのタブを待たせない役目は、タブを順番に回す取り出しが担う）
  if (q.count(k) >= (low ? QUEUE_LOW_PER_TAB : QUEUE_PER_TAB) && q.others(k) > 0) return Promise.reject(full());
  if (q.n >= (low ? QUEUE_LOW_MAX : QUEUE_MAX)) { // いっぱい: このタブより多く並べているタブの最後の 1 件を断って空ける（1 つのタブが埋めていても、ほかのタブは並べる）
    const out = q.evict(k);
    if (!out) return Promise.reject(full());
    out.rej(full());
  }
  return new Promise((res, rej) => q.push(k, { res, rej }));
}
function release() {
  const next = waiting.shift() || waitingLow.shift();
  if (next) next.res(); else active--;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fail(msg) {
  stats.errors++;
  stats.lastError = msg;
  saveSoon();
  return E(msg);
}
function note(msg) { // 件数には数えずに、ポップアップへ理由だけ出す（同じ値なら書かない）
  if (!same(stats.lastError, msg)) { stats.lastError = msg; saveSoon(); }
  return new Stop(msg);
}
// 判断-13/10: 無料枠では自分の dailyLimit を効かせない（無料枠は常に RELAY_DAILY_CAP のみ適用）。自分のキー時は 0=無制限
const dailyCap = () => (apiKey ? (settings.dailyLimit > 0 ? settings.dailyLimit : Infinity) : RELAY_DAILY_CAP);
// 無料枠の件数は中継と同じ区切り（UTC の日付 = 日本時間の午前 9 時）で、自分のキーの分とは別に数える
// 自分のキーで送った件数（1 日の上限と設定ページの表示に使う。stats.calls は無料枠の分も含む）。前の版の形の stats は load() で数にしてある
function keyCalls() {
  return Number(stats.keyCalls) || 0;
}
function relayCalls() {
  if (stats.relayDay !== relayDay()) { stats.relayDay = relayDay(); stats.relayCalls = 0; stats.relayTok = 0; }
  return stats.relayCalls;
}
// 取っておいた件数を戻す。待つあいだに日付が変わって数え直していたら、新しい日の分からは引かない
function giveBack(took) {
  if (stats.day === took.day && stats.calls > 0) stats.calls--;
  if (took.rday && stats.relayDay === took.rday && stats.relayCalls > 0) stats.relayCalls--;
  if (took.key && stats.day === took.day && stats.keyCalls > 0) stats.keyCalls--;
  saveSoon();
}
function gate(low) {
  // 依頼を受け取ったあとで「有効」を切った場合も、順番待ち・聞き直し待ちの分を送らない（受け取った時の確かめだけでは、待っている分が出ていく）
  if (!globalThis.jevConsented(settings)) throw new Stop(globalThis.jevM('err_consent'));
  if (!settings.enabled) throw new Stop(globalThis.jevM('err_off'));
  if (secretWait) throw Object.assign(E(globalThis.jevM('err_keyWait')), { gated: true, retryMs: 30e3 }); // キーと ID を読めるまで送らない。次の読み直しのころを休みの残りとして返す（ページ側は失敗に数えない）
  if (keyLost) throw new Stop(globalThis.jevM('err_keyLost')); // キーを入れ直すか消すまで（ページ側は設定が変わるまで待つ）
  if (Date.now() < pausedUntil) throw Object.assign(E(pausedMsg()), { gated: true }); // gated = 休みを理由に、送らずに断った
  rollDay();
  const limit = dailyCap(), used = apiKey ? keyCalls() : relayCalls();
  if (used >= limit) throw note(longStop().msg);
  if (low && used >= limit * LOW_SHARE) throw new Stop(globalThis.jevM('err_lowCap'));
}

async function callJev(text, low, topic = false, kind = 'site', nw = [], tab = null, sender = null, topicKeys = null, images = null) { // tab = 送り元のタブ（共有の順番待ちをタブごとに回す）
  // 話題・ページ種類の失敗は本体を止めない。1次ゲート（'gate'）は本体と同じくエラー計測対象にする
  const isAux = topic === true || topic === 'page';
  const bad = (m) => (isAux ? E(m) : fail(m));
  gate(low);
  if (sender && senderBlocked(sender)) throw new Stop(globalThis.jevM('err_blocked'));
  await slot(low, tab);
  try {
    for (let attempt = 0; ; attempt++) {
      try { gate(low); } catch (e) { if (attempt) delete e.gated; throw e; } // 1 回でも送ったあとの断りは、ページ側で要素の失敗に数える（送っていない依頼だけ gated）
      // 順番待ちのあいだに「このサイトでは使わない」へ入れられた場合も送らない（見送り-H-03除外の直し）
      if (sender && senderBlocked(sender)) throw new Stop(globalThis.jevM('err_blocked'));
      const model = settings.model, key = apiKey, relay = routeOf(key) === 'relay', custom = !topic ? activeCustom(key) : null;
      // H-4: 保存時と異なるプロバイダへ API キーを誤送信しない
      if (!relay && keyProvider && providerOf(model) !== keyProvider) {
        throw Object.assign(fail(globalThis.jevM('err_key', [`${keyProvider}≠${providerOf(model)}`])), { fatal: true });
      }
      const customT = topic === true ? activeCustomTopics(key) : null;
      const customP = topic === 'page' ? activeCustomPages(key) : null;
      // 件数は送る前に取っておき（同時に送る分が上限を越えないように）、返事が来なかった呼び出し（通信の失敗・返事の前の時間切れ）は戻す
      const took = { day: stats.day, rday: relay ? (relayCalls(), stats.relayDay) : '', key: !relay };
      if (!relay) stats.keyCalls = keyCalls() + 1;
      stats.calls++;
      if (relay) stats.relayCalls++;
      saveSoon();
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
      let res = null, body = null, netErr = null, answered = false;
      try {
        const f = topic === 'gate'
          ? buildGateFetch(text, { apiKey: key, model, installId, topics: topicKeys || [], nw })
          : buildFetch(text, { apiKey: key, model, installId, topic, kind, nw, customQuestions: custom, customTopicQuestions: customT, customPageQuestions: customP, topicKeys, cats: key ? settings.cats : null, images });
        const t0 = Date.now();
        res = await fetch(f.url, { ...f.init, signal: ctl.signal });
        answered = true; // 返事の頭が届いた（先方が受け取った）。本文を読む途中で切れても数える
        body = await res.json().catch((e) => { if (e.name === 'AbortError') throw e; return null; });
        if (res.ok) noteLat(Date.now() - t0); // タブ全体の天井を応答の速さに合わせる
      } catch (e) {
        res = null;
        netErr = globalThis.jevM(e.name === 'AbortError' ? 'err_timeout' : 'err_network');
      } finally {
        clearTimeout(timer);
      }
      if (!answered) giveBack(took);
      // 無料枠の中継の断り（終了・上限など）: 理由を出して、決まった時間は叩かない
      const rf = relay && res && !res.ok ? relayFailure(body && typeof body.error === 'string' ? body.error : '', res.status) : null;
      if (rf && !rf.retry) {
        if (apiKey !== key) throw E(globalThis.jevM('err_stale')); // キーを入れたあとに、中継の断りで止めない
        if (rf.pause) pause(rf.pause, rf.msg);
        if (rf.long) setStop({ kind: rf.long, msg: rf.msg });
        else if (++rejectStreak >= 3) { rejectStreak = 0; pause(15 * 60e3, rf.msg); } // 理由の分からない断りが続くなら、まとめて休む
        if (body && body.error === 'user_limit') setBudget(0);
        throw fail(rf.msg);
      }
      const retryable = !res || res.status === 408 || res.status === 429 || res.status >= 500;
      if (retryable) {
        if (attempt < RETRIES) {
          const ra = res && (Number(res.headers.get('retry-after-ms')) || Number(res.headers.get('retry-after')) * 1000);
          const wait = ra > 0 ? Math.min(ra, 20000) : Math.min(500 * 2 ** attempt, 5000) * (0.75 + Math.random() * 0.5);
          await sleep(wait);
          continue;
        }
        // 続けて失敗するなら、しばらく全体を止める（上限を無駄な呼び出しで使い切らない）
        if (res && (res.status === 429 || res.status === 529)) { { const m_ = globalThis.jevM('err_busy30', [res.status]); pause(30e3, m_); throw fail(m_); } }
        if (!topic && ++failStreak >= 5) { failStreak = 0; pause(60e3); throw fail(globalThis.jevM('err_streak1min', [res ? globalThis.jevM('err_http', [res.status]) : netErr])); }
        throw bad(res ? globalThis.jevM('err_http', [res.status]) : netErr);
      }
      if (!res.ok) {
        if (settings.model !== model || apiKey !== key) throw E(globalThis.jevM('err_stale')); // 直したあとに古い失敗で止めない
        if (res.status === 401 || res.status === 403) { { const m_ = globalThis.jevM('err_key', [res.status]); pause(10 * 60e3, m_); setStop({ kind: 'soft', msg: m_ }); throw fail(m_); } }
        if (res.status === 402) { { const m_ = globalThis.jevM('err_balance'); pause(10 * 60e3, m_); setStop({ kind: 'soft', msg: m_ }); throw fail(m_); } }
        const d = (body && body.detail) || (body && body.error && body.error.message);
        const detail = typeof d === 'string' ? d : d ? JSON.stringify(d) : '';
        if (res.status === 400 && /max_tokens/.test(detail)) throw bad(globalThis.jevM('err_tooLong'));
        // Google Gemini の入力セーフティブロック（HTTP 400 prohibited_content / safety 等）は文固有の拒否なので全体5分休止にしない
        const isGoogleSafetyBlock = res.status === 400 && (
          (body && body.error && /^(?:safety|prohibited_content|blocklist|image_safety|content_blocked)$/i.test(String(body.error.code || '')))
          || /Input blocked/i.test(detail)
        );
        if (isGoogleSafetyBlock) throw E(globalThis.jevM('err_reject', [res.status, detail.slice(0, 160)]));
        // 1 件だけなら、その文に固有の問題かもしれない。続いたら要求の形かモデル名の問題なので、まとめて休む
        if (!topic && ++rejectStreak >= 3) { rejectStreak = 0; { const m_ = globalThis.jevM('err_reject5min', [res.status, detail.slice(0, 160)]); pause(5 * 60e3, m_); throw fail(m_); } }
        throw bad(globalThis.jevM('err_reject', [res.status, detail.slice(0, 160)]));
      }
      let scores, mergedTopics = null;
      const baseKeys = !topic ? activeBaseKeys(key, kind, custom) : null;
      const tKeys = Array.isArray(topicKeys) && topicKeys.length ? topicKeys : TOPICS;
      try {
        scores = topic === 'gate' ? parseGateAnswers(body, text.length, !!(topicKeys && topicKeys.length))
          : topic === 'page' ? parsePage(body) : topic ? parseTopics(body, tKeys) : parseAnswers(body, baseKeys);
      } catch (e) { // その呼び出しの経路の組で読む
        if (!topic && ++failStreak >= 5) { failStreak = 0; { const m_ = globalThis.jevM('err_streak5min', [e.m || e.message]); pause(5 * 60e3, m_); throw fail(m_); } }
        throw bad(e.m || e.message);
      }
      if (!topic && Array.isArray(topicKeys) && topicKeys.length) {
        try { mergedTopics = parseTopics(body, topicKeys, 't_'); } catch { mergedTopics = null; } // 旧中継など t_ 未対応時は null でフォールバック
      }
      const resting = Date.now() < pausedUntil; // 休止中に届く成功は、休止の前に出した依頼の答え（休止中は gate が新しい送信を止める）。休みの印と理由は消さない
      if (!topic) { failStreak = 0; rejectStreak = 0; if (!resting) { if (stats.lastError) stats.lastError = ''; setStop(null); } }
      const n = body.usage && (body.usage.input_tokens ?? body.usage.total_input_tokens);
      if (Number.isInteger(n)) { stats.inTok += n; if (relay) stats.relayTok = (stats.relayTok || 0) + n; else stats.keyTok = (stats.keyTok || 0) + n; }
      // H-01 の直し: 上限による休み（stop.kind === 'free'）のときだけ残高更新を止める。混雑・通信失敗の短い休みのあいだに届いた成功は残り % を更新する
      const limitResting = resting && !!stop && stop.kind === 'free';
      if (relay && !limitResting) { const b = budgetOf(res.headers); if (b !== null && b !== budget) setBudget(b); }
      if (typeof body.model === 'string' && /^[^\p{C}]{1,200}$/u.test(body.model) && body.model !== lastModel) { // 名前として受けるのは 200 字以下の表示できる文字列だけ（巨大な値・制御文字で保存と覚え書きの全消しを繰り返させない）
        // 別名 (jev-latest) の指す先が変わった。古いモデルの点数と混ぜない
        if (lastModel) cacheClear(); // 待たない（入れ物の返事を待つあいだ、送信の枠を持ち続けない。手元の写しはその場で空になる）
        lastModel = body.model;
        chrome.storage.local.set({ lastModel });
      }
      saveSoon();
      return { scores, mergedTopics, key, model }; // 実際に使ったキー（経路）とモデルも返す（呼ぶ前に変わっていたら、覚え書きに入れないため）
    }
  } finally {
    release();
  }
}

// ---- 送る速さの上限（背景）: 枠ごと（タブ・文書・枠・急がないものかで分ける）と、タブ全体の天井 ----
// 枠ごとの上限はページ側の上限（1 枠 40 件・毎秒 3 件）と同じ程度なので、ふつうの流れには当たらない（乗っ取られたページがページ側の上限を外したときの歯止め）。
// 文書（documentId）ごとに数えるので、同じタブで文書が替わったら（別のページの読み込み・読み込み直し）新しく数え始める。SPA の移動（pushState）では文書も sender.url も替わらない（P-6）。
// タブ全体の天井は、背景全体の処理量（同時 CONCURRENCY 本 ÷ 応答時間）の半分ほど（TAB_SHARE_N 本分 ÷ 応答時間の移動平均。下限は RATE.tab・tabLow の毎秒 4・6 件）。
// 応答 0.8 秒なら毎秒 4 件（悪いページが枠を増やしても）、応答 0.2 秒なら毎秒 15 件（ニコニコの 4 本の道・トップと枠の一斉の送信を絞らない。急がないものの枠ごとの数も同じく上げる）。
// はじめの貯め（cap）は 60 件。トップと枠が 40 件ずつ一度に出すと、残りは毎秒の数で待つ（応答 0.2 秒なら 2 秒ほど。遅いときは 3 秒を超える分を休みの残り付きで断る）。
// 応答の速さは storage.session に残すので、service worker が起き直すたびに測り直すことはない。
// 急がないもの（ニコニコの流れるコメント・配信のチャット）は、対応サイトの規則からしか出ないので、別の天井で数える（ニコニコはコメントリストの行と流れるコメントの両方が要る）。
// 覚え書きから返る分・同じ文の問い合わせ中に相乗りする分は数えない。待ちが TURN_WAIT_MAX を超える分は待たせずに断り、待ちの見込みを休みの残りとして返す
// （ページ側は失敗に数えず、そのときにまだ画面の近くにある要素だけを聞き直す）。待ちの長さに上限があるので、待っている依頼の数も上限がある。
// あわせて、共有の順番待ちはタブごとに数を絞り、タブを順番に回して取り出す（slot・release）
const RATE = { frame: { cap: 50, perSec: 3 }, frameLow: { cap: 100, perSec: 10 }, tab: { cap: 60, perSec: 4 }, tabLow: { cap: 100, perSec: 6 } };
const TAB_SHARE_N = 3; // タブ 1 つが使ってよい同時の本数の目安（同時 CONCURRENCY 6 本の半分）
let latMs = 300, latSaved = 300; // 返事が来た依頼の応答時間の移動平均（はじめは、実測の中継の応答（中央 0.2 秒ほど）より少し遅い 0.3 秒とみなす。遅ければ数件で下がる。service worker が止まっても続くよう storage.session に置く）
const noteLat = (ms) => {
  latMs = Math.min(10000, Math.max(50, latMs * 0.8 + ms * 0.2));
  if (Math.abs(latMs - latSaved) > latSaved * 0.2 && globalThis.chrome) { latSaved = latMs; quiet(chrome.storage.session.set({ latMs: Math.round(latMs) })); }
};
const adapt = (r) => ({ cap: r.cap, perSec: Math.max(r.perSec, Math.round((TAB_SHARE_N * 10000) / latMs) / 10) }); // 応答が速いときは、毎秒の数を処理量の半分まで上げる
const tabRate = (low) => adapt(low ? RATE.tabLow : RATE.tab);
const TURN_WAIT_MAX = 3000;
const buckets = new Map(); // 'f:タブ:文書:枠:急がないか' か 't:タブ:急がないか' -> { tokens, at }
function bucket(key, r, now) {
  let b = buckets.get(key);
  if (!b) buckets.set(key, b = { tokens: r.cap, at: now });
  b.tokens = Math.min(r.cap, b.tokens + ((now - b.at) / 1000) * r.perSec); b.at = now;
  return b;
}
const waitOf = (b, r) => (b.tokens >= 1 ? 0 : ((1 - b.tokens) / r.perSec) * 1000);
async function tabTurn(sender, low) {
  const id = sender && sender.tab && sender.tab.id;
  if (typeof id !== 'number') return; // 拡張機能のページ（ポップアップの「文で試す」）
  const now = Date.now(), fr = low ? adapt(RATE.frameLow) : RATE.frame, tr = tabRate(low), tk = `t:${id}:${low ? 1 : 0}`; // 急がないもの（ニコニコの 4 本の道）は枠ごとの数も速さに合わせる
  const bf = bucket(`f:${id}:${sender.documentId || ''}:${sender.frameId || 0}:${low ? 1 : 0}`, fr, now), bt = bucket(tk, tr, now);
  const wait = Math.max(waitOf(bf, fr), waitOf(bt, tr));
  if (wait > TURN_WAIT_MAX) throw Object.assign(E(globalThis.jevM('err_queueFull')), { gated: true, retryMs: Math.ceil(wait) }); // 数えずに断る（gated = 送らずに断った）
  bf.tokens -= 1; bt.tokens -= 1; // 先に取る（足りなければ負になり、その分だけ待つ = 来た順）
  if (wait > 0) { await sleep(wait); if (buckets.get(tk) !== bt) throw Object.assign(E(globalThis.jevM('err_stale')), { gated: true, retryMs: 1000 }); } // 待つあいだにタブが閉じた: 送らない
}
const dropBuckets = (id) => { for (const k of [...buckets.keys()]) if (k.startsWith(`t:${id}:`) || k.startsWith(`f:${id}:`)) buckets.delete(k); };
// タブのトップが新しい文書を名乗ったら、前の文書の枠の分を捨てる（消えた文書の分を残さない）
const dropDocBuckets = (id, doc) => { for (const k of [...buckets.keys()]) if (k.startsWith(`f:${id}:`) && !k.startsWith(`f:${id}:${doc}:`)) buckets.delete(k); };

// 戻りは { scores, src, qv, nw }。qv は実際に聞いた（覚え書きなら、覚えたときの）基本の問いの組、nw は注に入れた攻撃とみなさない語
// kind は行の種類（site・nico・live）。直接の経路の 3 問の組を選ぶ。話題と中継の経路では使わない
async function judgeOne(text, useCache, low, topic, kind = 'site', sender = null, inc = false, raw = text, topicKeys = null, images = null, thumbTag = '') { // raw = 伏せる前の文（攻撃とみなさない語の当たりは、ページ側と同じくこちらで数える）
  kind = topic ? 'site' : globalThis.jevKind(kind);
  const k0 = apiKey, custom0 = !topic ? activeCustom(k0) : null, m0 = settings.model, qv0 = custom0 ? 'custom' : qvOf(k0, kind, m0);
  const nw0 = globalThis.jevNotAttackHits(raw, settings.notAttack);
  const tKeys = Array.isArray(topicKeys) && topicKeys.length ? topicKeys : null;
  const names = topic ? (tKeys || TOPICS) : activeBaseKeys(k0, kind, custom0);
  const keysSig = topic ? (tKeys ? tKeys.join(',') : '') : (k0 && !custom0 ? names.join(',') : '');
  const key = await keyOf(text, topic, k0, kind, nw0, keysSig, thumbTag);
  const mkHit = (s) => ({ scores: Object.fromEntries(names.map((n, i) => [n, s[i]])), src: 'bg', qv: qv0, nw: nw0, thumb: !!thumbTag });
  if (useCache) {
    const cached = await cacheGet(key);
    if (cached) return mkHit(cached);
  }
  if (inflight.has(key)) return inflight.get(key);
  if (sender && !topic) {
    await tabTurn(sender, low);
    if (useCache) { const cached = await cacheGet(key); if (cached) return mkHit(cached); }
    if (inflight.has(key)) return inflight.get(key);
  }
  const mergeT = !topic && tKeys ? tKeys : null;
  const p = callJev(text, low, topic, kind, nw0, sender && sender.tab ? sender.tab.id : null, sender, mergeT || (topic ? tKeys : null), images).then(async ({ scores, mergedTopics, key: used, model }) => {
    const usedCustom = !topic ? activeCustom(used) : null;
    const usedQv = usedCustom ? 'custom' : qvOf(used, kind, model);
    if (usedQv === qv0 && !used === !k0 && (!used || model === m0)) {
      cachePut(key, names.map((n) => scores[n]), !inc);
      if (mergedTopics && mergeT) {
        const tKey = await keyOf(text, true, used, 'site', nw0, mergeT.join(','), thumbTag);
        cachePut(tKey, mergeT.map((n) => mergedTopics[n]), !inc);
      }
    }
    return { scores, mergedTopics, src: 'new', qv: usedQv, nw: nw0, thumb: !!(images && images.length) };
  }).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}
// ---- ページの種類（P）: ページ（URL）ごとに 1 回（無料枠でも自分のキーでも）。失敗は話題と同じく、失敗の数や休みに数えない（1 日の上限には数える） ----
const tabPt = new Map(); // タブの番号 -> そのタブのトップの枠のページの種類 { url, pt, kind }（枠の中の文は、トップの種類を使う）
// service worker が止まっても残るよう storage.session にも置く（tabs と同じ。変わるのはページの移動のときだけなので、その場で書く）
const ptSave = () => { chrome.storage.session.set({ tabPt: Object.fromEntries(tabPt) }).catch(() => {}); };
// 依頼に載せる・鍵にする・控える URL は、オリジンとパスだけ（ページ側でも落としているが、背景でも念を押す。クエリと # の後ろに秘密が入りやすい）
const ptUrlOf = (u) => { try { const x = new URL(String(u || '')); return /^https?:$/.test(x.protocol) ? (x.origin + x.pathname).slice(0, 300) : ''; } catch { return ''; } };
// 種類の鍵にする完全な URL から、共有・追跡用の名前（同じページを別のページにしてしまう）を落とす。ページを決める ?v= や検索語は残す（412b865 のページ側と同じ。ページ側も同じ形で照合する）
const TRACK = /^(utm_\w+|fbclid|gclid|igshid|si|s|t|ref|ref_src|ref_url|feature|from|pp)$/;
const ptKeyOf = (u) => { try { const s = String(u), i = s.indexOf('#'), h = i >= 0 && /^#!?\//.test(s.slice(i)) ? s.slice(i, i + 200) : ''; const x = new URL((i >= 0 ? s.slice(0, i) : s).slice(0, 4000)); for (const k of [...x.searchParams.keys()]) if (TRACK.test(k)) x.searchParams.delete(k); return x.origin + x.pathname + (x.searchParams.size ? '?' + x.searchParams : '') + h; } catch { return ''; } }; // P-1R: ハッシュの道（#/・#!/）は鍵に残す（画面ごとの種類。手元の鍵だけ）
const originOf = (u) => { try { return new URL(String(u || '')).origin; } catch { return ''; } };
// 送る URL のパスの区切りにも伏せ字をかける（招待・共有のパスなど。秘密らしい区切りは丸ごと印にする）
const redactPath = (u) => { try { const x = new URL(u); return x.origin + x.pathname.split('/').map((p) => (p && redactSecrets(p) !== p ? SECRET_MARK : p)).join('/'); } catch { return u; } };
async function pageType(page, low = false, inc = false, tab = null) {
  await load();
  const k0 = apiKey, m0 = settings.model, customP = activeCustomPages(k0);
  const pVer = customP ? `CP:${JSON.stringify(customP)}` : `P:${PAGE_VERSION}`;
  const data = new TextEncoder().encode(`${pVer}\n${k0 ? m0 : RELAY_MODEL}\n${page.key || page.url}${page.held ? '\n\u0000held' : ''}`); // 鍵は # より前の完全な URL（送らない。ハッシュにして手元にだけ置く）。P-456R: 題を抑えた依頼（held）の答えは別の鍵（同じ URL の題ありの依頼に当てない）
  const key = [...new Uint8Array(await crypto.subtle.digest('SHA-256', data)).slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join(''); // 判定の鍵と同じく先頭 128 ビット
  const out = (s, src) => { const ps = Object.fromEntries(PAGE_KEYS.map((n, i) => [n, s[i]])); return { ps, ...globalThis.jevPageKind(ps), src }; };
  const cachedPage = await cacheGet(key);
  if (cachedPage) return out(cachedPage, 'bg');
  if (inflight.has(key)) return inflight.get(key);
  const p = callJev(page, low, 'page', 'site', [], tab).then(({ scores, key: used, model }) => {
    const arr = PAGE_KEYS.map((n) => scores[n]);
    if (!k0 === !used && (!used || model === m0)) cachePut(key, arr, !inc && !page.held); // 経路が同じなら覚える（中継のモデルは中継が決める。シークレットのタブの分は手元だけ）。P-5: 題を送らなかった答え（SPA で題が前のページのまま）も手元だけ（鍵は URL なので、題を付けて聞き直せるよう入れ物には残さない）
    return out(arr, 'new');
  }).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

// 2次詳細判定（基本の問いと、ON になっている話題だけを 1 往復に統合して聞く）
async function judgeDetailed(text, useCache = true, low = false, kind = 'site', sender = null, inc = false, raw = text, tKeys = null, images = null, thumbTag = '') {
  const activeT = Array.isArray(tKeys) ? tKeys : activeTopicKeys();
  const a = await judgeOne(text, useCache, low, false, kind, sender, inc, raw, activeT.length ? activeT : null, images, thumbTag);
  if (a.mergedTopics) {
    return { scores: a.scores, qv: a.qv, src: a.src, nw: a.nw, topics: a.mergedTopics, tsrc: a.src, thumb: !!a.thumb };
  }
  const t = activeT.length ? await judgeOne(text, useCache, low, true, 'site', sender, inc, raw, activeT, null, thumbTag).catch(() => null) : null;
  return { scores: a.scores, qv: a.qv, src: a.src, nw: a.nw, topics: t ? t.scores : null, tsrc: t ? t.src : '', thumb: !!a.thumb };
}

// ---- 2段階カスケード：1次軽量ゲート（最大8件を 40ms 窓でまとめて1往復スクリーニング） ----
const GATE_WINDOW_MS = 40;
const gateBatches = new Map();
const gateInflight = new Map();

function flushGateBatch(batchKey) {
  const b = gateBatches.get(batchKey);
  if (!b) return;
  gateBatches.delete(batchKey);
  if (b.timer) clearTimeout(b.timer);
  const items = b.items.filter((it) => !(it.sender && senderBlocked(it.sender)));
  for (const it of b.items) {
    if (it.sender && senderBlocked(it.sender)) it.reject(new Stop(globalThis.jevM('err_blocked')));
  }
  if (!items.length) return;
  const first = items[0];
  const batchNw = first.nw.slice(0, globalThis.JEV_NOTATTACK.maxHits); // 同一 nw 署名のバッチのみ結合（他タブへの nw 波及を防止: H-1）
  callJev(
    items.map((it) => it.text),
    first.low,
    'gate',
    'site',
    batchNw,
    first.sender && first.sender.tab ? first.sender.tab.id : null,
    first.sender,
    first.tKeys.length ? first.tKeys : null,
  ).then(async ({ scores: pBads, key: used, model }) => {
    const gateTh = jevGateThreshold(settings.threshold);
    for (let i = 0; i < items.length; i++) {
      const it = items[i], pBad = pBads[i];
      if (pBad < gateTh) {
        const benignScores = Object.fromEntries(it.baseNames.map((n) => [n, 0]));
        const benignTopics = it.tKeys.length ? Object.fromEntries(it.tKeys.map((n) => [n, 0])) : null;
        if (!used === !it.k0 && (!used || model === it.m0)) {
          cachePut(it.baseKey, it.baseNames.map(() => 0), !it.inc);
          if (benignTopics) {
            const tKey = await keyOf(it.text, true, used, 'site', it.nw, it.tKeys.join(','));
            cachePut(tKey, it.tKeys.map(() => 0), !it.inc);
          }
        }
        it.resolve({ scores: benignScores, qv: it.qv0, src: 'gate', nw: it.nw, topics: benignTopics, tsrc: benignTopics ? 'gate' : '', gate: pBad });
      } else {
        judgeDetailed(it.text, true, it.low, it.kind, it.sender, it.inc, it.raw, it.tKeys).then(it.resolve, it.reject);
      }
    }
  }).catch((e) => {
    const hardStop = (e && (e.fatal || e.paused || e.gated)) || Date.now() < pausedUntil;
    for (const it of items) {
      if (hardStop) it.reject(e);
      else judgeDetailed(it.text, true, it.low, it.kind, it.sender, it.inc, it.raw, it.tKeys).then(it.resolve, it.reject);
    }
  });
}

const isYtSender = (sender) => {
  try {
    const o = typeof sender?.origin === 'string' && sender.origin && sender.origin !== 'null' ? sender.origin : sender?.url;
    const h = new URL(o).hostname;
    return /(^|\.)youtube\.com$/i.test(h);
  } catch { return false; }
};
const senderOriginKey = (sender) => {
  try {
    const o = typeof sender?.origin === 'string' && sender.origin && sender.origin !== 'null' ? sender.origin : sender?.url;
    return new URL(o).origin;
  } catch { return ''; }
};

async function judge(text, useCache = true, low = false, kind = 'site', sender = null, inc = false, raw = text, ytTitle = false, ytVid = '') {
  await load();
  const tKeys = activeTopicKeys();
  const allowYt = !!ytTitle && !!settings.ytClickbait && (!sender || isYtSender(sender));
  if (allowYt && !tKeys.includes('yt_bait')) tKeys.push('yt_bait');
  const k0 = apiKey, m0 = settings.model;
  const normKind = globalThis.jevKind(kind);
  const validVid = allowYt && typeof ytVid === 'string' && VALID_YT_VID.test(ytVid) ? ytVid : '';
  const useThumb = useCache && !!validVid && !!k0 && providerOf(m0) === 'liquid';
  if (useThumb) {
    // 自分の Liquid API キー＋ytClickbait ON 時のみ、1次テキストゲートを迂回してサムネ画像付きで2次詳細判定へ直行
    const thumbData = await fetchYtThumb(validVid, inc);
    if (thumbData) return judgeDetailed(text, useCache, low, normKind, sender, inc, raw, tKeys, [thumbData], validVid);
  }
  const canGate = useCache
    && !useThumb
    && !activeCustom(k0)
    && normKind !== 'fic' && normKind !== 'ref' && normKind !== 'fan'
    && text.length <= GATE_MAX_ITEM_CHARS;
  if (!canGate) return judgeDetailed(text, useCache, low, normKind, sender, inc, raw, tKeys);

  const nw0 = globalThis.jevNotAttackHits(raw, settings.notAttack);
  const qv0 = qvOf(k0, normKind, m0);
  const baseNames = activeBaseKeys(k0, normKind, null);
  const keysSig = k0 ? baseNames.join(',') : '';
  const baseKey = await keyOf(text, false, k0, normKind, nw0, keysSig);
  const cachedBase = await cacheGet(baseKey);
  if (cachedBase) {
    const scores = Object.fromEntries(baseNames.map((n, i) => [n, cachedBase[i]]));
    const t = tKeys.length ? await judgeOne(text, true, low, true, 'site', sender, inc, raw, tKeys).catch(() => null) : null;
    return { scores, qv: qv0, src: 'bg', nw: nw0, topics: t ? t.scores : null, tsrc: t ? t.src : '' };
  }
  const gKey = `${baseKey}:${tKeys.join(',')}`;
  if (gateInflight.has(gKey)) return gateInflight.get(gKey);
  if (inflight.has(baseKey)) return judgeDetailed(text, true, low, normKind, sender, inc, raw, tKeys);
  if (sender) {
    await tabTurn(sender, low);
    const cachedAfterTurn = await cacheGet(baseKey);
    if (cachedAfterTurn) {
      const scores = Object.fromEntries(baseNames.map((n, i) => [n, cachedAfterTurn[i]]));
      const t = tKeys.length ? await judgeOne(text, true, low, true, 'site', sender, inc, raw, tKeys).catch(() => null) : null;
      return { scores, qv: qv0, src: 'bg', nw: nw0, topics: t ? t.scores : null, tsrc: t ? t.src : '' };
    }
    if (gateInflight.has(gKey)) return gateInflight.get(gKey);
  }

  const tabId = sender && sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : 'x';
  const originKey = senderOriginKey(sender);
  const p = new Promise((resolve, reject) => {
    // H-1: タブ・オリジン・シークレット・nw 署名ごとにバッチを分離
    const batchKey = `${k0 ? 'd:' + m0 : 'r'}:${low ? 1 : 0}:${tabId}:${originKey}:${inc ? 1 : 0}:${tKeys.join(',')}:${JSON.stringify(nw0)}`;
    let b = gateBatches.get(batchKey);
    if (!b) {
      b = { items: [], timer: setTimeout(() => flushGateBatch(batchKey), GATE_WINDOW_MS) };
      gateBatches.set(batchKey, b);
    }
    b.items.push({ text, raw, kind: normKind, nw: nw0, baseKey, baseNames, tKeys, qv0, k0, m0, low, inc, sender, resolve, reject });
    if (b.items.length >= GATE_MAX_BATCH) flushGateBatch(batchKey);
  }).finally(() => gateInflight.delete(gKey));
  gateInflight.set(gKey, p);
  return p;
}

const hostMatch = (h, x) => x && (h === x || h.endsWith('.' + x));
function senderBlocked(sender) { // ページ側の判断の念押し（M-3: ホスト未解決・例外時はフェイルクローズで true）
  if (!settings.enabled || !globalThis.jevConsented(settings)) return true;
  try {
    const o = typeof sender?.origin === 'string' && sender.origin && sender.origin !== 'null' ? sender.origin : sender?.url;
    const h = new URL(o).hostname;
    if (!h) return true;
    return settings.exclude.some((x) => hostMatch(h, x));
  } catch { return true; }
}

// 拡張機能のページ（ポップアップ・設定ページ）からの知らせか。設定ページと入れた直後のポップアップはタブで開くので、sender.tab の有無では分けない。
// content script の送り元の URL は、そのページ（http・https）の URL になる
const fromExt = (sender) => !!sender && sender.id === chrome.runtime.id && typeof sender.url === 'string' && sender.url.startsWith(chrome.runtime.getURL(''));
// 拡張機能のページだけが使う種類（ポップアップ・設定ページ）。content script からは受けない（乗っ取られたページから、ほかのタブの状態を読む・除外の確かめを通らずに判定させる・覚え書きを消す、をさせない）
const EXT_ONLY = new Set(['test', 'stats', 'tabInfo', 'clearCache', 'getKey', 'setKey']);

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg || typeof msg !== 'object') return false;
  if (EXT_ONLY.has(msg.type) && !fromExt(sender)) return false;
  // ポップアップ: キーの表示と保存。キーは秘密の入れ物に置き、storage.local には有無と保存の回数だけ
  if (msg.type === 'getKey' || msg.type === 'setKey') {
    load().then(async () => {
      // wait = 入れ物を読めていない / lost = 入れ物が空でキーを読み出せない / pending = 書けていない新しいキーがある
      if (msg.type === 'getKey') { reply({ apiKey: pendingKey !== null ? pendingKey : secretWait || keyLost ? '' : apiKey, wait: secretWait, lost: keyLost, pending: pendingKey !== null, failed: pendingFailed }); return; } // 保留しているキーは、保存した値として見せる
      const v = typeof msg.apiKey === 'string' ? msg.apiKey : '';
      if (typeof msg.model === 'string') {
        const m = msg.model.trim();
        if (m && m.length <= 120 && !/[\s\x00-\x1f]/.test(m)) settings.model = m;
      }
      if (secretWait) { // 入れ物を読めるまで書けない: 新しい値として持ち、読めたら（入れ物の古いキーで上書きせずに）書く
        pendingKey = v; pendingFailed = false; chrome.storage.session.set({ pendingKey: v }).catch(() => {});
        reply({ ok: false, pending: true }); return;
      }
      if (await secretWrite({ apiKey: v, keyProvider: v ? providerOf(settings.model) : '', ...(installId ? { installId } : {}), moved: 1 })) { await keySaved(v); reply({ ok: true }); return; } // 入れ物に書けた（M-4: storage.local への平文キー新規書き込みは廃止）
      reply({ ok: false }); // 書けなかった（容量など）: キーは前のまま。keyRev も進めない（ポップアップが知らせる）
    });
    return true;
  }
  if (msg.type === 'judge' || msg.type === 'test') {
    const fromPage = msg.type === 'judge';
    load().then(() => {
      // オフの間・同意の前は、ポップアップの「文で試す」も含めて一切送らない
      if (!globalThis.jevConsented(settings)) throw new Stop(globalThis.jevM('err_consent'));
      if (!settings.enabled) throw new Stop(globalThis.jevM('err_off'));
      if (fromPage && senderBlocked(sender)) throw new Stop(globalThis.jevM('err_blocked'));
      { const raw = clipText(msg.text); return judge(redactSecrets(raw), fromPage, !!msg.low, msg.kind, sender, !!(sender.tab && sender.tab.incognito), raw, fromPage && msg.ytTitle === true, fromPage ? msg.ytVid : ''); } // 秘密らしい部分は、覚え書きの鍵を作る前に伏せる（送る文と鍵をそろえる）。種類の載っていない依頼（「文で試す」など）・知らない値は site
    }).then((r) => reply({ scores: r.scores, qv: r.qv, src: r.src, nw: r.nw, topics: r.topics, tsrc: r.tsrc, thumb: !!r.thumb }), (e) => reply({ error: globalThis.jevMsg(e.m || e.message), fatal: !!e.fatal, paused: e.gated ? Math.max(0, e.retryMs || 0, pausedUntil - Date.now()) : 0 })).then(mark); // 文にするのはここ（その時の言語で）。paused = 休みを理由に送らずに断ったときの、休みの残り（ページ側は、この断りを要素の失敗に数えない）
    return true;
  }
  // ページの種類（P）: トップの枠だけが聞く。答えはタブに覚え、枠の中の文にも配る
  if (msg.type === 'pagetype') {
    const id = sender.tab && sender.tab.id, url = ptUrlOf(msg.url), so = originOf(sender.url), keyUrl = typeof msg.key === 'string' ? ptKeyOf(msg.key) : '';
    load().then(() => {
      if (!globalThis.jevConsented(settings)) throw new Stop(globalThis.jevM('err_consent'));
      if (!settings.enabled) throw new Stop(globalThis.jevM('err_off'));
      if (senderBlocked(sender)) throw new Stop(globalThis.jevM('err_blocked'));
      if (!url || !so || originOf(url) !== so || (keyUrl && originOf(keyUrl) !== so)) throw new Stop(globalThis.jevM('err_blocked')); // 送り元のページと別のオリジンの種類は受けない（乗っ取ったページに、別のサイトの種類の覚え書きを書き換えさせない）
      // 枠の中からは聞かない。先読みから表に出た文書は、トップの枠でも番号が 0 でないので、枠の種類でも見る（'tab' と同じ。査読の直し）
      if (sender.frameId && !(sender.frameType === 'outermost_frame' && sender.documentLifecycle === 'active')) throw new Stop(globalThis.jevM('err_blocked'));
      if (typeof id === 'number' && tabPt.delete(id)) { ptSave(); quiet(chrome.tabs.sendMessage && chrome.tabs.sendMessage(id, { type: 'pt', pt: '', kind: 'site', ps: null })); } // 聞き直しのあいだ、前のページの種類を枠の中へ渡さない（P-1R-4: 枠の古い種類もリセット）
      return pageType({ url: redactPath(url), key: keyUrl || url, held: msg.titleHeld === true && !msg.title, title: redactSecrets(String(msg.title || '').slice(0, 200)), first: redactSecrets(String(msg.first || '').slice(0, 900)).replace(/\n/g, ' ') }, false, !!(sender.tab && sender.tab.incognito), id); // 題と最初の文は、切ってから伏せる。最初の文は行の区切りを残して届くので、伏せてから 1 行にまとめる
    }).then((r) => {
      const t = typeof id === 'number' ? tabs.get(id) : null;
      // 答えが返るまでに、タブのトップが別の文書へ移っていたら、その答えは置かない（前のページの種類を新しいページの枠へ渡さない。査読の直し）
      if (typeof id === 'number' && (!t || !t.doc || !sender.documentId || t.doc === sender.documentId)) {
        tabPt.set(id, { url, pt: r.pt, kind: r.kind, doc: sender.documentId || '' });
        ptSave();
        quiet(chrome.tabs.sendMessage && chrome.tabs.sendMessage(id, { type: 'pt', pt: r.pt, kind: r.kind, ps: r.ps })); // 枠の中の文へ
      }
      reply(r);
    }, (e) => reply({ error: globalThis.jevMsg(e.m || e.message), fatal: !!e.fatal, paused: e.gated ? Math.max(0, e.retryMs || 0, pausedUntil - Date.now()) : 0 })).then(mark); // paused は判定の返事と同じ意味
    return true;
  }
  if (msg.type === 'pagetypeOf') { // 枠の中: そのタブのトップの種類（まだ無ければ null。決まったら 'pt' で配る）
    load().then(async () => { // 起き直した直後は、覚えを読み込んでから答える
      const id = sender.tab && sender.tab.id, p = typeof id === 'number' ? tabPt.get(id) : null, t = typeof id === 'number' ? tabs.get(id) : null;
      let ok = !!p && (!p.doc || !t || !t.doc || p.doc === t.doc); // 今のトップの文書の答えだけ
      // 覚えた文書がもうトップに無い（止まっているあいだに別のページへ移り、新しいトップの名乗りより先に枠が聞いた）なら渡さない。トップの文書に呼びかけて確かめる
      // 戻る・進むの控え（bfcache）に入った文書は返事をしない（実測）ので、1 秒で打ち切る
      if (ok && p.doc) { const ping = chrome.tabs.sendMessage(id, { type: 'ping' }, { documentId: p.doc }).catch(() => null), pong = await Promise.race([ping, new Promise((r) => setTimeout(() => r('timeout'), 1000))]);
        // 時間切れのあとに返事が来た（トップが重かっただけ）: 種類がまだ同じなら、聞いた枠へ配る（枠の側は 'pt' の受け口で受け取る）。bfcache の文書は返事をしないので、ここは通らない
        if (pong === 'timeout') ping.then((late) => { if (late && late.ok && tabPt.get(id) === p) quiet(chrome.tabs.sendMessage(id, { type: 'pt', pt: p.pt, kind: p.kind, ps: null }, { frameId: sender.frameId })); });
        if (!pong || pong === 'timeout' || !pong.ok) { ok = false; if (pong !== 'timeout' && tabPt.get(id) === p) { tabPt.delete(id); ptSave(); } } } // 時間切れ（重いページか bfcache）は種類を消さない
      reply(ok ? { pt: p.pt, kind: p.kind } : null); // URL は返さない（枠の側は種類しか使わない。別オリジンの枠へトップの URL を渡さない）
    });
    return true;
  }
  // ページのトップの枠の名乗り: このページで動いているか。新しい文書なら、件数を 0 から数え直す
  if (msg.type === 'tab') {
    const id = sender.tab && sender.tab.id;
    // トップの枠だけ。先読みから表に出た文書は、枠の番号が 0 でないことがあるので、枠の種類でも見る
    if (typeof id !== 'number' || (sender.frameId && !(sender.frameType === 'outermost_frame' && sender.documentLifecycle === 'active'))) return false;
    load().then(() => {
      const doc = sender.documentId || '', old = tabs.get(id);
      // 同じ文書（X などの画面移動・設定の変更）なら件数を引き継ぐ。トップより先に枠の中が数え始めていた分（doc が空）も引き継ぐ
      const keep = old && !old.stale && (old.doc === doc || old.doc === '');
      if (!keep && tabPt.delete(id)) { ptSave(); quiet(chrome.tabs.sendMessage && chrome.tabs.sendMessage(id, { type: 'pt', pt: '', kind: 'site', ps: null })); } // 新しい文書: 前のページの種類を枠の中へ渡さない（P-1R-4）
      if (!keep && doc) dropDocBuckets(id, doc); // 前の文書の枠の送る速さの数えを捨てる
      // 「戻る」でそのまま戻ったページ（back）は、数えた文をもう送り直さない。ページが持っている累計を受け取る（今日の合計には足さない）
      const own = (v) => (msg.back === true ? Math.max(0, Math.min(1e6, Math.round(Number(v) || 0))) : 0);
      tabs.set(id, { doc, state: typeof msg.state === 'string' && Object.hasOwn(globalThis.JEV_STATE, msg.state) ? msg.state : 'none', seen: keep ? old.seen : own(msg.seen), hid: keep ? old.hid : own(msg.hid) }); // 状態は知っている名前だけ（'constructor' などの継いだ名前で表示の塗り直しを止めさせない）
      mark(); paint(id); tabsSoon(); idsSoon();
    });
    return false;
  }
  // 件数（ページ側でまとめて送ってくる）: 今日の合計と、そのタブの「読み込んでから」の両方に足す。枠の中の分もタブに足す
  if (msg.type === 'cnt') {
    load().then(() => {
      const hid = Math.max(0, Math.min(100000, Math.round(Number(msg.hid) || 0))), seen = Math.max(0, Math.min(100000, Math.round(Number(msg.seen) || 0)));
      if (hid) { rollDay(); stats.hidden += hid; saveSoon(); }
      const id = sender.tab && sender.tab.id;
      if (typeof id !== 'number') return;
      const t = tabs.get(id) || { doc: '', state: 'none', seen: 0, hid: 0 };
      if (t.stale) return;
      t.seen += seen; t.hid += hid;
      // P-1R-3: 同じサイトの枠（iframe）でコメントを判定しているとき、トップの「見つからない」表示を稼働中（on）へ昇格する
      const upgraded = sender.frameId > 0 && seen > 0 && (t.state === 'nocomment' || t.state === 'nocommentinc' || t.state === 'ptfail');
      if (upgraded) t.state = 'on';
      tabs.set(id, t);
      if (hid || upgraded) paint(id);
      tabsSoon();
    });
    return false;
  }
  // ポップアップ: いまのタブの状態と件数
  if (msg.type === 'tabInfo') {
    load().then(() => { mark(); const t = tabs.get(msg.tabId) || null, ls = longStop(); reply({ tab: t, mark: globalMark(), stop: ls ? globalThis.jevMsg(ls.msg) : '', soft: !!ls && ls.kind === 'soft', paused: Math.max(0, pausedUntil - Date.now()), pauseMsg: globalThis.jevMsg(pausedMsg()) }); }); // pauseMsg = 短い休み（通信の失敗が続いた等）の理由。休んでいなければ ''
    return true;
  }
  if (msg.type === 'stats') {
    load().then(() => { mark(); rollDay(); reply({ stats: { ...stats, keyCalls: keyCalls(), lastError: globalThis.jevMsg(stats.lastError) }, pauseMsg: globalThis.jevMsg(secretWait ? globalThis.jevM('err_keyWait') : keyLost ? globalThis.jevM('err_keyLost') : pausedMsg()), hasKey: !!apiKey || (secretWait && hadKey) || keyLost, route: (secretWait && hadKey) || keyLost ? 'direct' : routeOf(apiKey), keyWait: secretWait, keyLost, budget: stats.relayDay && stats.relayDay !== relayDay() ? null : budget, limit: dailyCap(), cached: cache.size, paused: Math.max(0, pausedUntil - Date.now()) }); }); // 設定ページの使用量の欄に、キーを読めない・読み出せない理由も出す
    return true;
  }
  if (msg.type === 'clearCache') {
    load().then(cacheClear).then(() => reply({ ok: true }));
    return true;
  }
  return false;
});

load(); // 起動時にアイコンの表示を合わせる

// 3.2.1 以下からの更新か判定（判断-50: 更新後1回だけポップアップにお知らせを出す）
function isVerAtMost321(v) {
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(String(v || ''));
  if (!m) return false;
  const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3] || 0)];
  return a < 3 || (a === 3 && (b < 2 || (b === 2 && c <= 1)));
}
// 入れた直後に、はじめの説明（同意）を開く。同意するまでは何も送らない
chrome.runtime.onInstalled.addListener((d) => {
  if (d.reason === 'install') chrome.tabs.create({ url: chrome.runtime.getURL('popup.html') });
  if (d.reason === 'update') {
    markStale().catch(() => {});
    if (isVerAtMost321(d.previousVersion)) chrome.storage.local.set({ scopeNotice: true }).catch(() => {});
  }
});
// H-35 の直し: 読み込み済みの http(s) タブで名乗っていないタブ（入れる前から開いていたタブ等）にも、ツールチップで読み込み直しの案内を出す
function paintUnloadedHint(tab) {
  if (!tab || typeof tab.id !== 'number' || tab.status !== 'complete' || tabs.has(tab.id) || globalMark()) return;
  try {
    const u = new URL(tab.url || '');
    if (!/^https?:$/.test(u.protocol) || /^(chromewebstore|chrome)\.google\.com$/.test(u.hostname)) return;
  } catch { return; }
  const hint = globalThis.jevT('p_reloadHint');
  if (hint && chrome.action.setTitle) quiet(chrome.action.setTitle({ tabId: tab.id, title: globalThis.jevT('namePrefix', NAME(), hint) }));
}
if (chrome.tabs && chrome.tabs.onActivated) chrome.tabs.onActivated.addListener(({ tabId }) => { load().then(() => chrome.tabs.get(tabId).then(paintUnloadedHint, () => {})); });
if (chrome.tabs && chrome.tabs.onUpdated) chrome.tabs.onUpdated.addListener((tabId, ch, tab) => { if (ch.status === 'complete') load().then(() => paintUnloadedHint(tab)); });
if (chrome.tabs.onRemoved) chrome.tabs.onRemoved.addListener((id) => { dropBuckets(id); load().then(() => { if (tabPt.delete(id)) ptSave(); }); if (tabs.delete(id)) { tabsSoon(); idsSoon(); } });
// ブラウザを起動し直したあとは、タブの番号が変わる。前の番号を残さない
if (chrome.runtime.onStartup) chrome.runtime.onStartup.addListener(() => { load().then(() => { idsSaved = null; idsSoon(); }); });
