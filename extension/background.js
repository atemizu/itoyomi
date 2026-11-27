import { TOPIC_VERSION, PAGE_VERSION, PAGE_KEYS, parsePage, qvOf, TOPICS, parseTopics, RELAY_DAILY_CAP, mergeSettings, parseAnswers, routeOf, buildFetch, newInstallId, relayFailure, budgetOf, relayDay, RELAY_MODEL, clipText } from './jev.js';

const CACHE_MAX = 12000; // 話題の答えやニコニコの視聴ページの組ごとの答えも同じ入れ物に別の鍵で入るので、多めに持つ
const CONCURRENCY = 6;
const TIMEOUT_MS = 10000; // 応答の本文を読み終えるまで
const RETRIES = 2; // 408/429/5xx と通信の失敗だけ、間を空けて
const QUEUE_MAX = 500; // 画面の投稿の順番待ち
const QUEUE_LOW_MAX = 1500; // チャット・流れるコメントの順番待ち
const LOW_SHARE = 0.5; // 急がないものは 1 日の上限の半分まで

let ready = null;
let settings = mergeSettings();
let apiKey = '';
let installId = ''; // 無料枠の中継に名乗る乱数（この拡張機能の入れ直しで変わる）
let budget = null; // 無料枠の今日の残り（0〜1）。まだ聞いていなければ null
let cache = new Map(); // key -> 点数（組の鍵の並び。直接 = attack・manip・wrap〔流れるコメント・配信のチャットは vp も〕/ 中継 = attack・divisive・quarrel）か、話題の点数（挿入順 = 古い順）
let stats = null;
let lastModel = '';
const inflight = new Map(); // key -> Promise
const waiting = []; // 画面の投稿
const waitingLow = []; // 数が多くて急がないもの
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
  const s = { day: today(), calls: 0, inTok: 0, hidden: 0, errors: 0, lastError: '' };
  if (old && old.relayDay === relayDay()) Object.assign(s, { relayDay: old.relayDay, relayCalls: Number(old.relayCalls) || 0, relayTok: Number(old.relayTok) || 0 });
  return s;
};

// ---- 判定の覚え書きは IndexedDB に（storage に置くと、書くたびに全タブへ中身ごと通知が飛ぶ） ----
// 開く処理が成功も失敗も返さないまま止まると、起動の load() が終わらず全体が黙って止まる。
// 覚え書きは無くても動く部品なので、数秒で打ち切って覚え書き無しで進む。打ち切ったあとしばらくは開き直さない（止まった開く処理を積み増さない）
const CACHE_OPEN_MS = 3000, CACHE_RETRY_MS = 60e3;
let dbp = null, dbDownUntil = 0;
function db() {
  if (!dbp) {
    if (Date.now() < dbDownUntil) return Promise.reject(new Error('cache-down'));
    dbp = new Promise((res, rej) => {
      let late = false;
      const timer = setTimeout(() => { late = true; dbDownUntil = Date.now() + CACHE_RETRY_MS; rej(new Error('cache-open-timeout')); }, CACHE_OPEN_MS);
      const r = indexedDB.open('jev-cache', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('scores', { autoIncrement: true });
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
// 読み出しも数秒で打ち切る（開けたのに取引が終わらない場合）。打ち切ったあとに届いた中身は使わない（その間に覚えた答えを消さない）
const CACHE_LOAD_MS = 5000;
function cacheLoad() {
  let gaveUp = false, timer = null;
  return Promise.race([
    cacheRead(() => gaveUp),
    new Promise((r) => { timer = setTimeout(() => { gaveUp = true; r(); }, CACHE_LOAD_MS); }),
  ]).finally(() => clearTimeout(timer));
}
async function cacheRead(late) {
  const rows = (await tx('readonly', (s) => s.getAll())) || [];
  if (late()) return;
  cache = new Map(rows.map((r) => [r.k, r.s]));
  if (rows.length > CACHE_MAX * 1.25) { // 古いものを捨てて詰め直す
    const keep = rows.slice(-CACHE_MAX);
    cache = new Map(keep.map((r) => [r.k, r.s]));
    await tx('readwrite', (s) => { s.clear(); for (const r of keep) s.add(r); });
  }
}
function cachePut(k, s) {
  cache.set(k, s);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  tx('readwrite', (st) => { st.add({ k, s }); });
}
function cacheClear() {
  cache.clear();
  return tx('readwrite', (s) => { s.clear(); });
}

function load() {
  if (!ready) {
    ready = Promise.all([
      chrome.storage.local.get(['settings', 'apiKey', 'hasKey', 'stats', 'lastModel', 'cache', 'installId']),
      chrome.storage.session.get(['pausedUntil', 'pauseMsg', 'budget', 'budgetDay', 'tabs', 'stop']).catch(() => ({})),
      cacheLoad(),
    ]).then(([s, ses]) => {
      settings = mergeSettings(s.settings);
      apiKey = s.apiKey || '';
      if (s.hasKey !== !!apiKey) chrome.storage.local.set({ hasKey: !!apiKey }); // 前の版から上げたとき・書きそこねたとき
      stats = s.stats && s.stats.day === today() ? s.stats : freshStats(s.stats);
      lastModel = s.lastModel || '';
      pausedUntil = Number(ses && ses.pausedUntil) || 0;
      pauseMsg = (ses && ses.pauseMsg) || '';
      budget = ses && typeof ses.budget === 'number' && ses.budgetDay === relayDay() ? ses.budget : null;
      tabs = new Map(Object.entries((ses && ses.tabs) || {}).map(([k, v]) => [Number(k), v]));
      stop = (ses && ses.stop) || null;
      installId = /^[0-9a-f]{32}$/.test(s.installId || '') ? s.installId : newInstallId();
      if (installId !== s.installId) chrome.storage.local.set({ installId });
      if (s.cache) chrome.storage.local.remove('cache'); // 1.x の置き場所の後始末
      badge();
    });
  }
  return ready;
}

chrome.storage.onChanged.addListener((ch, area) => {
  if (area !== 'local') return;
  if (ch.settings) {
    const next = mergeSettings(ch.settings.newValue);
    const changed = next.model !== settings.model || next.dailyLimit !== settings.dailyLimit;
    if (next.model !== settings.model && apiKey) pause(0);
    const badgeChanged = next.badge !== settings.badge;
    settings = next;
    if (changed) { setStop(null); clearError(); }
    badge();
    if (badgeChanged) paintAll();
  }
  if (ch.apiKey) { apiKey = ch.apiKey.newValue || ''; if (!ch.hasKey || ch.hasKey.newValue !== !!apiKey) chrome.storage.local.set({ hasKey: !!apiKey }); pause(0); failStreak = 0; rejectStreak = 0; setStop(null); clearError(); mark(); }
});

// 名前は使う時に引く（getManifest().name は __MSG_ を置き換えないブラウザがある）
const NAME = () => globalThis.jevT('extName') || (chrome.runtime.getManifest ? chrome.runtime.getManifest().name : 'itoyomi');
// 失敗の文の値 → 例外（message は符号。返事を作る所で文にする）。前の版の文字列もそのまま持てる
const E = (m) => Object.assign(new Error(typeof m === 'string' ? m : m && m.code), { m });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const ICON = (p) => ({ 16: `icons/${p}16.png`, 32: `icons/${p}32.png`, 48: `icons/${p}48.png` });
const quiet = (p) => { if (p && p.catch) p.catch(() => {}); }; // 閉じたタブへの表示の失敗は黙って捨てる
// その日のうちは戻らない休み（1 日の上限・無料枠の上限・無料枠の終了）。休んでいなければ null
function longStop() {
  if (!stats) return null;
  rollDay();
  const limit = dailyCap(), used = apiKey ? stats.calls : relayCalls();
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
    chrome.action.getTitle({ tabId: id }).then((cur) => {
      if (tabs.get(id) !== t) return; // 待つあいだに名乗り直した
      if (cur === t.title) paint(id); else { tabs.delete(id); tabsSoon(); idsSoon(); }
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

const PROMPT_REV = 'u2'; // 問いの誤判定対策を入れたら上げて古いキャッシュを使わないようにする
async function keyOf(text, topic = false, key = apiKey, kind = 'site', nw = []) {
  const custom = !topic ? activeCustom(key) : null;
  const customT = topic === true ? activeCustomTopics(key) : null;
  const rev = key ? `:${PROMPT_REV}` : '';
  const ver = topic ? (customT ? `CT:${JSON.stringify(customT)}` : `T:${TOPIC_VERSION}${rev}`) : custom ? `C:${JSON.stringify(custom)}` : `${qvOf(key, kind)}${rev}`;
  const data = new TextEncoder().encode(`${ver}\n${key ? settings.model : RELAY_MODEL}\n${nw.length ? `NW:${JSON.stringify(nw)}\n` : ''}${text}`);
  const buf = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return [...buf.slice(0, 10)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

class Stop extends Error { // 聞き直しても無駄な止まり方（キーなし・上限）
  constructor(m) { super(typeof m === 'string' ? m : m && m.code); this.m = m; this.fatal = true; }
}

function slot(low) {
  if (active < CONCURRENCY) { active++; return Promise.resolve(); }
  const q = low ? waitingLow : waiting;
  if (q.length >= (low ? QUEUE_LOW_MAX : QUEUE_MAX)) return Promise.reject(E(globalThis.jevM('err_queueFull')));
  return new Promise((r) => q.push(r));
}
function release() {
  const next = waiting.shift() || waitingLow.shift();
  if (next) next(); else active--;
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
const dailyCap = () => (apiKey
  ? (settings.dailyLimit > 0 ? settings.dailyLimit : Infinity)
  : (settings.dailyLimit > 0 ? Math.min(settings.dailyLimit, RELAY_DAILY_CAP) : RELAY_DAILY_CAP)); // 自分のキー時は 0=無制限、無料枠は中継の上限に合わせる
// 無料枠の件数は中継と同じ区切り（UTC の日付 = 日本時間の午前 9 時）で、自分のキーの分とは別に数える
function relayCalls() {
  if (stats.relayDay !== relayDay()) { stats.relayDay = relayDay(); stats.relayCalls = 0; stats.relayTok = 0; }
  return stats.relayCalls;
}
// 取っておいた件数を戻す。待つあいだに日付が変わって数え直していたら、新しい日の分からは引かない
function giveBack(took) {
  if (stats.day === took.day && stats.calls > 0) stats.calls--;
  if (took.rday && stats.relayDay === took.rday && stats.relayCalls > 0) stats.relayCalls--;
  saveSoon();
}
function gate(low) {
  if (Date.now() < pausedUntil) throw E(pausedMsg());
  rollDay();
  const limit = dailyCap(), used = apiKey ? stats.calls : relayCalls();
  if (used >= limit) throw note(longStop().msg);
  if (low && used >= limit * LOW_SHARE) throw new Stop(globalThis.jevM('err_lowCap'));
}

async function callJev(text, low, topic = false, kind = 'site', nw = []) {
  // 話題の依頼の失敗は、失敗の件数にも「続いたら休む」にも数えない（話題だけの不調で、3 問の判定まで止めない）
  const bad = (m) => (topic ? E(m) : fail(m));
  gate(low);
  await slot(low);
  try {
    for (let attempt = 0; ; attempt++) {
      gate(low);
      const model = settings.model, key = apiKey, relay = routeOf(key) === 'relay', custom = !topic ? activeCustom(key) : null;
      const customT = topic === true ? activeCustomTopics(key) : null;
      const customP = topic === 'page' ? activeCustomPages(key) : null;
      // 件数は送る前に取っておき（同時に送る分が上限を越えないように）、返事が来なかった呼び出し（通信の失敗・返事の前の時間切れ）は戻す
      const took = { day: stats.day, rday: relay ? (relayCalls(), stats.relayDay) : '' };
      stats.calls++;
      if (relay) stats.relayCalls++;
      saveSoon();
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
      let res = null, body = null, netErr = null, answered = false;
      try {
        const f = buildFetch(text, { apiKey: key, model, installId, topic, kind, nw, customQuestions: custom, customTopicQuestions: customT, customPageQuestions: customP });
        res = await fetch(f.url, { ...f.init, signal: ctl.signal });
        answered = true; // 返事の頭が届いた（先方が受け取った）。本文を読む途中で切れても数える
        body = await res.json().catch((e) => { if (e.name === 'AbortError') throw e; return null; });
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
        const d = body && body.detail;
        const detail = typeof d === 'string' ? d : d ? JSON.stringify(d) : '';
        if (res.status === 400 && /max_tokens/.test(detail)) throw bad(globalThis.jevM('err_tooLong'));
        // 1 件だけなら、その文に固有の問題かもしれない。続いたら要求の形かモデル名の問題なので、まとめて休む
        if (!topic && ++rejectStreak >= 3) { rejectStreak = 0; { const m_ = globalThis.jevM('err_reject5min', [res.status, detail.slice(0, 160)]); pause(5 * 60e3, m_); throw fail(m_); } }
        throw bad(globalThis.jevM('err_reject', [res.status, detail.slice(0, 160)]));
      }
      let scores;
      try { scores = topic === 'page' ? parsePage(body) : topic ? parseTopics(body) : parseAnswers(body, custom ? custom.map((q) => q.key) : globalThis.jevQset(qvOf(key, kind)).keys); } catch (e) { // その呼び出しの経路の組で読む
        if (!topic && ++failStreak >= 5) { failStreak = 0; { const m_ = globalThis.jevM('err_streak5min', [e.m || e.message]); pause(5 * 60e3, m_); throw fail(m_); } }
        throw bad(e.m || e.message);
      }
      if (!topic) { failStreak = 0; rejectStreak = 0; if (stats.lastError) stats.lastError = ''; setStop(null); }
      const n = body.usage && body.usage.input_tokens;
      if (Number.isInteger(n)) { stats.inTok += n; if (relay) stats.relayTok = (stats.relayTok || 0) + n; }
      if (relay) { const b = budgetOf(res.headers); if (b !== null && b !== budget) setBudget(b); }
      if (typeof body.model === 'string' && body.model !== lastModel) {
        // 別名 (jev-latest) の指す先が変わった。古いモデルの点数と混ぜない
        if (lastModel) cacheClear(); // 待たない（入れ物の返事を待つあいだ、送信の枠を持ち続けない。手元の写しはその場で空になる）
        lastModel = body.model;
        chrome.storage.local.set({ lastModel });
      }
      saveSoon();
      return { scores, key, model }; // 実際に使ったキー（経路）とモデルも返す（呼ぶ前に変わっていたら、覚え書きに入れないため）
    }
  } finally {
    release();
  }
}

// 戻りは { scores, src, qv, nw }。qv は実際に聞いた（覚え書きなら、覚えたときの）基本の問いの組、nw は注に入れた攻撃とみなさない語
// kind は行の種類（site・nico・live）。直接の経路の 3 問の組を選ぶ。話題と中継の経路では使わない
async function judgeOne(text, useCache, low, topic, kind = 'site') {
  kind = topic ? 'site' : globalThis.jevKind(kind);
  const k0 = apiKey, custom0 = !topic ? activeCustom(k0) : null, qv0 = custom0 ? 'custom' : qvOf(k0, kind), m0 = settings.model;
  const nw0 = globalThis.jevNotAttackHits(text, settings.notAttack); // 3.2.0 から無料枠でも（中継が注を足す）
  const names = topic ? TOPICS : custom0 ? custom0.map((q) => q.key) : globalThis.jevQset(qv0).keys;
  const key = await keyOf(text, topic, k0, kind, nw0);
  // src: 覚え書きから出したか（bg）、新しく聞いたか（new）
  if (useCache && cache.has(key)) { const s = cache.get(key); return { scores: Object.fromEntries(names.map((n, i) => [n, s[i]])), src: 'bg', qv: qv0, nw: nw0 }; }
  if (inflight.has(key)) return inflight.get(key);
  const p = callJev(text, low, topic, kind, nw0).then(({ scores, key: used, model }) => {
    const usedCustom = !topic ? activeCustom(used) : null;
    const usedQv = usedCustom ? 'custom' : qvOf(used, kind);
    // 鍵を作ったあとに経路かモデルが変わった問い合わせは、覚え書きに入れない（古い鍵に、別の組・別のモデルの答えを入れない）。
    // 経路もモデルも同じなら、キーが別のキーに替わっていても入れる（同じ問いの答えなので）。中継のモデルは鍵に入らない
    if (usedQv === qv0 && !used === !k0 && (!used || model === m0)) cachePut(key, names.map((n) => scores[n]));
    return { scores, src: 'new', qv: usedQv, nw: nw0 }; // 実際に聞いた組の版と、注に入れた語
  }).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}
// ---- ページの種類（P）: ページ（URL）ごとに 1 回（無料枠でも自分のキーでも）。失敗は話題と同じく、失敗の数や休みに数えない（1 日の上限には数える） ----
const tabPt = new Map(); // タブの番号 -> そのタブのトップの枠のページの種類 { url, pt, kind }（枠の中の文は、トップの種類を使う）
async function pageType(page, low = false) {
  await load();
  const k0 = apiKey, m0 = settings.model, customP = activeCustomPages(k0);
  const pVer = customP ? `CP:${JSON.stringify(customP)}` : `P:${PAGE_VERSION}`;
  const data = new TextEncoder().encode(`${pVer}\n${k0 ? m0 : RELAY_MODEL}\n${String(page.url || '').slice(0, 300)}`);
  const key = [...new Uint8Array(await crypto.subtle.digest('SHA-256', data)).slice(0, 10)].map((b) => b.toString(16).padStart(2, '0')).join('');
  const out = (s, src) => { const ps = Object.fromEntries(PAGE_KEYS.map((n, i) => [n, s[i]])); return { ps, ...globalThis.jevPageKind(ps), src }; };
  if (cache.has(key)) return out(cache.get(key), 'bg');
  if (inflight.has(key)) return inflight.get(key);
  const p = callJev(page, low, 'page').then(({ scores, key: used, model }) => {
    const arr = PAGE_KEYS.map((n) => scores[n]);
    if (!k0 === !used && (!used || model === m0)) cachePut(key, arr); // 経路が同じなら覚える（中継のモデルは中継が決める）
    return out(arr, 'new');
  }).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

// 基本の 3 問と、話題の 8 問（要るときだけ）は別々の依頼。3 問の依頼の中身は、話題を入れても変わらない。
// 話題の依頼が失敗しても、3 問の答えはそのまま返す（話題の点数は無しになる）。
async function judge(text, useCache = true, low = false, kind = 'site') {
  await load();
  const a = await judgeOne(text, useCache, low, false, kind);
  // 話題は 3 問の答えが取れてから聞く（3 問が上限・休止・失敗のときに、話題の分だけ件数と費用を使わない）
  const t = topicsWanted() ? await judgeOne(text, useCache, low, true).catch(() => null) : null;
  return { scores: a.scores, qv: a.qv, src: a.src, nw: a.nw, topics: t ? t.scores : null, tsrc: t ? t.src : '' };
}

const hostMatch = (h, x) => x && (h === x || h.endsWith('.' + x));
function senderBlocked(sender) { // ページ側の判断の念押し
  if (!settings.enabled || !globalThis.jevConsented(settings)) return true;
  try {
    const h = new URL(sender.url).hostname;
    return !!h && settings.exclude.some((x) => hostMatch(h, x));
  } catch { return false; }
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.type === 'judge' || msg.type === 'test') {
    const fromPage = msg.type === 'judge';
    load().then(() => {
      // オフの間・同意の前は、ポップアップの「文で試す」も含めて一切送らない
      if (!globalThis.jevConsented(settings)) throw new Stop(globalThis.jevM('err_consent'));
      if (!settings.enabled) throw new Stop(globalThis.jevM('err_off'));
      if (fromPage && senderBlocked(sender)) throw new Stop(globalThis.jevM('err_blocked'));
      return judge(clipText(msg.text), fromPage, !!msg.low, msg.kind); // 種類の載っていない依頼（「文で試す」など）・知らない値は site
    }).then((r) => reply({ scores: r.scores, qv: r.qv, src: r.src, nw: r.nw, topics: r.topics, tsrc: r.tsrc }), (e) => reply({ error: globalThis.jevMsg(e.m || e.message), fatal: !!e.fatal })).then(mark); // 文にするのはここ（その時の言語で）
    return true;
  }
  // ページの種類（P）: トップの枠だけが聞く。答えはタブに覚え、枠の中の文にも配る
  if (msg.type === 'pagetype') {
    const id = sender.tab && sender.tab.id;
    load().then(() => {
      if (!globalThis.jevConsented(settings)) throw new Stop(globalThis.jevM('err_consent'));
      if (!settings.enabled) throw new Stop(globalThis.jevM('err_off'));
      if (senderBlocked(sender)) throw new Stop(globalThis.jevM('err_blocked'));
      // 枠の中からは聞かない。先読みから表に出た文書は、トップの枠でも番号が 0 でないので、枠の種類でも見る（'tab' と同じ。査読の直し）
      if (sender.frameId && !(sender.frameType === 'outermost_frame' && sender.documentLifecycle === 'active')) throw new Stop(globalThis.jevM('err_blocked'));
      if (typeof id === 'number') tabPt.delete(id); // 聞き直しのあいだ、前のページの種類を枠の中へ渡さない
      return pageType({ url: msg.url, title: msg.title, first: msg.first });
    }).then((r) => {
      const t = typeof id === 'number' ? tabs.get(id) : null;
      // 答えが返るまでに、タブのトップが別の文書へ移っていたら、その答えは置かない（前のページの種類を新しいページの枠へ渡さない。査読の直し）
      if (typeof id === 'number' && (!t || !t.doc || !sender.documentId || t.doc === sender.documentId)) {
        tabPt.set(id, { url: String(msg.url || '').slice(0, 300), pt: r.pt, kind: r.kind, doc: sender.documentId || '' });
        quiet(chrome.tabs.sendMessage && chrome.tabs.sendMessage(id, { type: 'pt', pt: r.pt, kind: r.kind, ps: r.ps })); // 枠の中の文へ
      }
      reply(r);
    }, (e) => reply({ error: globalThis.jevMsg(e.m || e.message), fatal: !!e.fatal })).then(mark);
    return true;
  }
  if (msg.type === 'pagetypeOf') { // 枠の中: そのタブのトップの種類（まだ無ければ null。決まったら 'pt' で配る）
    const id = sender.tab && sender.tab.id, p = typeof id === 'number' ? tabPt.get(id) : null, t = typeof id === 'number' ? tabs.get(id) : null;
    reply(p && (!p.doc || !t || !t.doc || p.doc === t.doc) ? { url: p.url, pt: p.pt, kind: p.kind } : null); // 今のトップの文書の答えだけ
    return false;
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
      if (!keep) tabPt.delete(id); // 新しい文書: 前のページの種類を枠の中へ渡さない
      // 「戻る」でそのまま戻ったページ（back）は、数えた文をもう送り直さない。ページが持っている累計を受け取る（今日の合計には足さない）
      const own = (v) => (msg.back === true ? Math.max(0, Math.min(1e6, Math.round(Number(v) || 0))) : 0);
      tabs.set(id, { doc, state: typeof msg.state === 'string' && globalThis.JEV_STATE[msg.state] ? msg.state : 'none', seen: keep ? old.seen : own(msg.seen), hid: keep ? old.hid : own(msg.hid) });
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
      tabs.set(id, t);
      if (hid) paint(id);
      tabsSoon();
    });
    return false;
  }
  // ポップアップ: いまのタブの状態と件数
  if (msg.type === 'tabInfo') {
    load().then(() => { mark(); const t = tabs.get(msg.tabId) || null, ls = longStop(); reply({ tab: t, mark: globalMark(), stop: ls ? globalThis.jevMsg(ls.msg) : '', soft: !!ls && ls.kind === 'soft', paused: Math.max(0, pausedUntil - Date.now()) }); });
    return true;
  }
  if (msg.type === 'stats') {
    load().then(() => { mark(); rollDay(); reply({ stats: { ...stats, lastError: globalThis.jevMsg(stats.lastError) }, pauseMsg: globalThis.jevMsg(pausedMsg()), hasKey: !!apiKey, route: routeOf(apiKey), budget: stats.relayDay && stats.relayDay !== relayDay() ? null : budget, limit: dailyCap(), cached: cache.size, paused: Math.max(0, pausedUntil - Date.now()) }); });
    return true;
  }
  if (msg.type === 'clearCache') {
    load().then(cacheClear).then(() => reply({ ok: true }));
    return true;
  }
  return false;
});

load(); // 起動時にアイコンの表示を合わせる

// 入れた直後に、はじめの説明（同意）を開く。同意するまでは何も送らない
chrome.runtime.onInstalled.addListener((d) => {
  if (d.reason === 'install') chrome.tabs.create({ url: chrome.runtime.getURL('popup.html') });
  if (d.reason === 'update') markStale().catch(() => {});
});
if (chrome.tabs.onRemoved) chrome.tabs.onRemoved.addListener((id) => { tabPt.delete(id); if (tabs.delete(id)) { tabsSoon(); idsSoon(); } });
// ブラウザを起動し直したあとは、タブの番号が変わる。前の番号を残さない
if (chrome.runtime.onStartup) chrome.runtime.onStartup.addListener(() => { load().then(() => { idsSaved = null; idsSoon(); }); });
