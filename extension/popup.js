import { DEFAULTS, PRICE_PER_MTOK, RELAY_DAILY_CAP, mergeSettings } from './jev.js';

const $ = (id) => document.getElementById(id);
const T = globalThis.jevT, TN = globalThis.jevTn;
globalThis.jevApplyI18n(document); // html の文をブラウザの言語で埋める（日本語なら今のまま）
// 今の組の、門で見る分類（attack・manip）の名前（版が増えても、ここだけ古い名前が残らないように。wrap・vp は門に入れないので出さない）
const directNames = () => globalThis.jevJoin(globalThis.jevMainKeys(globalThis.JEV_QV.direct).map((k) => globalThis.jevCatName(globalThis.JEV_QV.direct, k)));
// 分類のチェック: 今の組の鍵（どの種類の組にもある鍵を、出てくる順に。vp は流れるコメント・配信のチャットの組だけにある）
const directCats = () => { const seen = []; for (const qv of new Set(Object.values(globalThis.JEV_QKIND))) for (const k of globalThis.jevQset(qv).keys) if (!seen.includes(k)) seen.push(k); return seen; };
const catQvOf = (k) => Object.values(globalThis.JEV_QKIND).find((qv) => globalThis.jevQset(qv).keys.includes(k)); // その鍵を持つ組（名前を引くため）
// 話題の行ごとの補足（文は使う時に引く）
const TOPIC_NOTE = {
  politics: () => T('pn_politics', directNames(), Math.round(globalThis.JEV_TOPIC.base * 100), globalThis.jevTopicModeName('off')),
  social: () => T('pn_social'),
  celeb: () => T('pn_celeb'),
  spam: () => T('pn_spam'),
};
// 分類のチェック: 3.2.0 から、無料枠でも自分のキーでも同じ組（今の組の鍵を全部）
let catsMade = false;
function showCats() {
  if (!catsMade) {
    catsMade = true;
    $('cats').replaceChildren(...directCats().map((k) => {
      const box = Object.assign(document.createElement('input'), { type: 'checkbox' });
      box.dataset.cat = k;
      box.onchange = () => save({ cats: { ...settings.cats, [k]: box.checked } });
      const l = document.createElement('label');
      l.append(box, ` ${globalThis.jevCatName(catQvOf(k), k)}`);
      return l;
    }));
  }
  for (const el of document.querySelectorAll('[data-cat]')) el.checked = !!settings.cats[el.dataset.cat];
  $('catsNote').textContent = T('p_catsNow', globalThis.jevJoin(directCats().map((k) => globalThis.jevCatName(catQvOf(k), k)))); // 「いまの問い」は分類を全部
}
let settings = { ...DEFAULTS };
// 名前は _locales の extName の 1 か所（getManifest().name は __MSG_ を置き換えないブラウザがある）
document.title = $('name').textContent = T('extName') || chrome.runtime.getManifest().name;

async function save(patch) {
  settings = { ...settings, ...patch };
  // いまの既定は見た（外した既定を、あとで勝手に戻さない）。保存する一覧には、まだ見ていなかった既定が読み込みの時に足してあるので、
  // どの設定を保存するときも書く（欄を触ったときだけ書くと、siSeen の無い人に新しい既定が届かない）
  settings.siSeen = globalThis.JEV_DEFAULT_SITES;
  settings.exSeen = globalThis.JEV_DEFAULT_EXCLUDE;
  await chrome.storage.local.set({ settings });
}

// 1 日の上限の欄は、いま実際に効いている数を出す（無料枠では中継に合わせた上限まで）
let freeTier = null; // 背景に聞くまで分からない
function showLimit() {
  const capped = freeTier && settings.dailyLimit > RELAY_DAILY_CAP;
  if (document.activeElement !== $('dailyLimit')) $('dailyLimit').value = capped ? RELAY_DAILY_CAP : settings.dailyLimit;
  $('limitNote').textContent = !freeTier ? ''
    : capped ? TN('p_limitCapped', RELAY_DAILY_CAP, RELAY_DAILY_CAP, settings.dailyLimit)
      : TN('p_limitFree', RELAY_DAILY_CAP, RELAY_DAILY_CAP);
}
function show() {
  const agreed = globalThis.jevConsented(settings);
  $('consent').hidden = agreed; $('main').hidden = $('enabledRow').hidden = !agreed; // 同意の前は説明だけを出す
  $('consentChanged').hidden = !globalThis.jevConsentOld(settings); // 前の版の説明に同意していた人には「説明が変わりました」
  $('enabled').checked = settings.enabled;
  if (document.activeElement !== $('model')) $('model').value = settings.model;
  $('threshold').value = settings.threshold;
  $('thv').textContent = `${Math.round(settings.threshold * 100)}%`;
  $('mode').value = settings.mode;
  showLimit();
  showCats();
  $('generic').checked = settings.generic;
  $('nicoDanmaku').checked = settings.nicoDanmaku;
  $('joke').checked = !!settings.joke;
  if (document.activeElement !== $('exclude')) $('exclude').value = settings.exclude.join('\n');
  if (document.activeElement !== $('sites')) $('sites').value = settings.sites.join('\n');
  if (document.activeElement !== $('mute')) $('mute').value = settings.mute.join('\n');
  if (document.activeElement !== $('allow')) $('allow').value = settings.allow.join('\n');
  if (document.activeElement !== $('notAttack')) $('notAttack').value = settings.notAttack.join('\n');
  $('badge').checked = !!settings.badge;
  for (const sel of document.querySelectorAll('[data-topic]')) { if (document.activeElement !== sel) sel.value = settings.topics[sel.dataset.topic]; }
  // 政治の行は、全体のしきい値がもう 30% 以下で 3 つの分類が全部入なら、何も足さない
  // 「何も足しません」: 直接の経路の 3 つの鍵だけで見る（無料枠用の鍵を切にしても結果は変わらない）。付けるのは「攻撃的な文を隠す」を選べる行だけ
  const base = globalThis.JEV_TOPIC.base, idle = settings.threshold <= base && globalThis.jevMainKeys(globalThis.JEV_QV.direct).every((k) => settings.cats[k]); // 門で見る attack・manip だけで見る
  for (const n of document.querySelectorAll('[data-topic-note]')) n.textContent = TOPIC_NOTE[n.dataset.topicNote]() + (idle && globalThis.jevTopicModes(n.dataset.topicNote).includes('strict') ? T('pn_idle', Math.round(settings.threshold * 100)) : '');
  // 門で見る分類の名前は、今の組から差し込む
  $('topicHelp').textContent = T('p_topicHelp', globalThis.jevTopicModeName('hide'), globalThis.jevTopicModeName('strict'), directNames(), Math.round(base * 100));
  $('topicNote').textContent = T('p_topicCost'); // 話題を入れると、文 1 件につき問い合わせが 1 回増える（無料枠でも自分のキーでも）
  if (tabHost) {
    $('siteRow').hidden = false;
    const hit = excludeHit(tabHost); // 親のホスト（proton.me など）で入っているときは、その行を相手にする
    $('siteName').textContent = hit && hit !== tabHost ? T('p_siteIncl', hit, tabHost) : tabHost;
    const [before, after = ''] = T('p_siteOff', '\u0000').split('\u0000'); // ホスト名（太字）が文の途中に入る
    $('siteBefore').textContent = before; $('siteAfter').textContent = after;
    $('siteOff').checked = !!hit;
  }
}

let tabHost = '', tabId = null, inTab = false;
const excludeHit = (h) => settings.exclude.find((x) => x && (h === x || h.endsWith('.' + x)));
try {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const u = tab && tab.url ? new URL(tab.url) : null;
  if (u && /^https?:$/.test(u.protocol)) tabHost = u.hostname;
  if (tab && typeof tab.id === 'number') tabId = tab.id;
  inTab = !!(await chrome.tabs.getCurrent()); // 入れた直後にタブで開く説明の画面（ポップアップではない）
} catch {}

// いちばん上の 1 行: いまのタブで動いているか（色だけに頼らず、文で出す）と、読み込んでからの件数
async function showHere() {
  if (inTab || !globalThis.jevConsented(settings) || tabId === null) { $('here').hidden = true; return; }
  const [info, pong, tab] = await Promise.all([
    chrome.runtime.sendMessage({ type: 'tabInfo', tabId }).catch(() => null),
    chrome.tabs.sendMessage(tabId, { type: 'ping' }).catch(() => null), // 返事があれば、ページ側は生きている
    chrome.tabs.get(tabId).catch(() => null),
  ]);
  const S = globalThis.JEV_STATE, t = info && info.tab;
  const state = pong && pong.ok && pong.state ? pong.state : '';
  // 「読み込み直すと動きます」と言い切るのは、更新で切れたと分かっているタブだけ（返事の無いページには、ウェブストアや PDF もある）
  // 休み: 理由と、一時的なものなら、いつ確かめ直すかを出す
  const mins = info && info.paused ? Math.max(1, Math.ceil(info.paused / 60e3)) : 0;
  const again = !info || !info.stop ? '' : info.soft ? TN('p_softAgain', mins, mins) : mins ? TN('p_again', mins, mins) : '';
  const st = globalThis.jevState;
  const text = info && info.mark === 'off' ? st('off') : info && info.stop ? T('p_resting', info.stop) + again
    : state ? st(state) : t && t.stale ? st('stale') : tab && tab.status === 'loading' ? T('p_loading') : st('none');
  const on = state === 'on' && !(info && (info.mark || info.stop));
  $('here').hidden = false;
  $('here').className = on ? 'on' : 'no';
  $('hereState').textContent = text;
  $('hereCount').textContent = t && !t.stale && state ? TN('p_hereCount', t.seen, t.seen, t.hid) : '';
}

async function refreshStats() {
  const r = await chrome.runtime.sendMessage({ type: 'stats' });
  if (!r) return;
  const s = r.stats;
  const usd = (s.inTok / 1e6) * PRICE_PER_MTOK;
  $('stats').textContent = TN('p_stats', s.hidden, s.hidden, s.calls, s.inTok.toLocaleString(globalThis.jevLang()), '$' + usd.toFixed(4), r.cached); // ドル記号は値に入れる（文字の $$ が差し込みの隣にあると Chrome が崩す）
  showHere();
  const rest = (ms) => { const [k, n] = ms >= 3600e3 ? ['p_restHours', Math.round(ms / 3600e3)] : ms >= 60e3 ? ['p_restMins', Math.ceil(ms / 60e3)] : ['p_restSecs', Math.ceil(ms / 1000)]; return TN(k, n, n); };
  $('err').textContent = [s.errors ? TN('p_fails', s.errors, s.errors) : '', r.pauseMsg || s.lastError, r.paused ? T('p_restLeft', rest(r.paused)) : ''].filter(Boolean).join(' ');
  const free = r.route === 'relay';
  $('route').textContent = free
    ? T('p_routeFree', typeof r.budget === 'number' ? T('p_budget', Math.round(r.budget * 100)) : '')
    : T('p_routeKey');
  if (freeTier !== free) { freeTier = free; show(); } else showLimit();
  $('keyState').textContent = r.hasKey ? T('p_keySaved') : T('p_keyNone');
  $('forget').hidden = !r.hasKey;
  $('model').disabled = free; // 無料枠ではモデルは中継が決める
  $('model').title = free ? T('p_modelTitle') : '';
}

const stored = await chrome.storage.local.get('settings');
settings = mergeSettings(stored.settings);
show();
refreshStats();
setInterval(refreshStats, 1500); // 開いているあいだ数字を追う
chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.settings) { settings = mergeSettings(ch.settings.newValue); show(); refreshStats(); } });

$('agree').onclick = () => save({ consent: true, consentVer: globalThis.JEV_CONSENT_VER }).then(show);
$('enabled').onchange = (e) => save({ enabled: e.target.checked });
// ポップアップは外を押すと消える（そのとき change は来ない）ので、打つ手が止まったら保存する。途中の値は保存しない。
const timers = {};
const later = (name, fn) => { clearTimeout(timers[name]); timers[name] = setTimeout(fn, 600); };
const now = (name) => clearTimeout(timers[name]);
$('model').oninput = (e) => later('model', () => { const v = e.target.value.trim(); if (v) save({ model: v }); });
$('model').onchange = (e) => now('model') || save({ model: e.target.value.trim() || DEFAULTS.model }).then(show);
$('threshold').oninput = (e) => { save({ threshold: Number(e.target.value), thUser: true }); $('thv').textContent = `${Math.round(e.target.value * 100)}%`; };
$('mode').onchange = (e) => save({ mode: e.target.value });
// 1 日の上限: 読めない値は保存せず、前の値のまま欄の下に「数で入れてください」と出す（黙って既定に戻さない）。
// 打ち終えたら（change）、読んだ数を欄に書き戻す（20,000 → 20000。何件になったかが見える）
const keepLimit = (n) => freeTier && n >= RELAY_DAILY_CAP && settings.dailyLimit >= RELAY_DAILY_CAP; // 無料枠で上限以上を打った: 自分のキー用に取ってある数は変えない
const limitBad = (bad) => { $('limitBad').hidden = !bad; };
$('dailyLimit').oninput = (e) => later('limit', () => {
  if (!e.target.value.trim()) { limitBad(false); return; } // 消しただけ（打ちかけ）: 何もしない
  const n = globalThis.jevParseLimit(e.target.value);
  limitBad(n === null);
  if (n !== null && !keepLimit(n)) save({ dailyLimit: n });
});
$('dailyLimit').onchange = (e) => {
  now('limit');
  const n = globalThis.jevParseLimit(e.target.value);
  limitBad(n === null);
  const done = n === null || keepLimit(n) ? Promise.resolve() : save({ dailyLimit: n });
  return done.then(() => { e.target.value = ''; e.target.blur(); show(); }); // 欄を空にしてから出し直す: 今の上限（読んだ数・前の値）が入る
};
$('generic').onchange = (e) => save({ generic: e.target.checked });
$('nicoDanmaku').onchange = (e) => save({ nicoDanmaku: e.target.checked });
$('joke').onchange = (e) => save({ joke: e.target.checked });
$('badge').onchange = (e) => save({ badge: e.target.checked });
const toHost = (x) => { try { return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(x) ? x : 'https://' + x.replace(/^\*?\./, '')).hostname.replace(/\.$/, ''); } catch { return ''; } };
const excludeOf = (v) => [...new Set(v.split(/\s+/).map(toHost).filter(Boolean))];
// 打っている途中は「足す」だけ（消す・直すの途中で、開いているタブの除外が外れないように）。確定は欄を離れたとき。
let committed = null;
$('exclude').onfocus = () => { committed = settings.exclude; };
$('exclude').oninput = (e) => later('exclude', () => save({ exclude: [...new Set([...(committed || settings.exclude), ...excludeOf(e.target.value)])] }));
$('exclude').onchange = (e) => { now('exclude'); committed = null; save({ exclude: excludeOf(e.target.value) }).then(show); };
// 使うサイト: 打っている途中は保存せず、欄を離れたとき・手が止まったときに保存（消せるように、足すだけにはしない）
$('sites').oninput = (e) => later('sites', () => save({ sites: excludeOf(e.target.value) }));
$('sites').onchange = (e) => { now('sites'); save({ sites: excludeOf(e.target.value) }).then(show); };
// 話題のチェックリスト（試作）: 行ごとに 丸ごと隠す／攻撃的な文を隠す／切。選べる形は行ごとに決まっている（政治は「丸ごと隠す」を出さない）
for (const [k] of globalThis.JEV_TOPICS) {
  const name = globalThis.jevTopicRow(k);
  const sel = document.createElement('select');
  sel.dataset.topic = k;
  for (const v of [...globalThis.jevTopicModes(k), 'off']) sel.append(Object.assign(document.createElement('option'), { value: v, textContent: globalThis.jevTopicModeName(v) }));
  sel.onchange = () => save({ topics: { ...settings.topics, [k]: sel.value } });
  const row = Object.assign(document.createElement('div'), { className: 'trow' });
  row.append(Object.assign(document.createElement('div'), { textContent: name }), sel);
  if (TOPIC_NOTE[k]) { const n = Object.assign(document.createElement('div'), { className: 'dim' }); n.dataset.topicNote = k; row.append(n); }
  $('topics').append(row);
}
show();
// ミュートする語: 打っている途中では保存しない（半端な語で隠れないように）。欄を離れたときに保存
// ポップアップは外を押すと change が来ないまま閉じるので、打つ手が止まったときにも保存する（日本語入力の変換中は待つ）
$('mute').oninput = (e) => { if (!e.isComposing) later('mute', () => save({ mute: globalThis.jevMuteWords(e.target.value.split('\n')) })); };
$('mute').addEventListener('compositionend', (e) => later('mute', () => save({ mute: globalThis.jevMuteWords(e.target.value.split('\n')) })));
$('mute').onchange = (e) => { now('mute'); save({ mute: globalThis.jevMuteWords(e.target.value.split('\n')) }).then(show); };
// 許可する語: ミュートの語と同じ保存の仕方（打つ手が止まったとき・変換が終わったとき・欄を離れたとき）
const saveAllow = (v) => save({ allow: globalThis.jevAllowWords(v.split('\n')) });
$('allow').oninput = (e) => { if (!e.isComposing) later('allow', () => saveAllow(e.target.value)); };
$('allow').addEventListener('compositionend', (e) => later('allow', () => saveAllow(e.target.value)));
$('allow').onchange = (e) => { now('allow'); saveAllow(e.target.value).then(show); };
// 攻撃とみなさない語: ミュートの語と同じ保存の仕方
const saveNotAttack = (v) => save({ notAttack: globalThis.jevNotAttackWords(v.split('\n')) });
// 打っている途中の短い語で保存すると、その語の入った文を注つきで聞き直す（費用）ので、手が止まってから 3 秒待つ（欄を離れたときはすぐ。査読の直し）
const laterLong = (name, fn) => { clearTimeout(timers[name]); timers[name] = setTimeout(fn, 3000); };
$('notAttack').oninput = (e) => { if (!e.isComposing) laterLong('notAttack', () => saveNotAttack(e.target.value)); };
$('notAttack').addEventListener('compositionend', (e) => laterLong('notAttack', () => saveNotAttack(e.target.value)));
$('notAttack').onchange = (e) => { now('notAttack'); saveNotAttack(e.target.value).then(show); };
$('siteOff').onchange = (e) => {
  const name = excludeHit(tabHost) || tabHost;
  const rest = settings.exclude.filter((x) => x !== name);
  save({ exclude: e.target.checked ? [...rest, name] : rest }).then(show);
};
$('saveKey').onclick = async () => {
  const v = $('key').value.trim();
  if (!v) return;
  await chrome.storage.local.set({ apiKey: v, hasKey: true });
  $('key').value = '';
  refreshStats();
};
$('forget').onclick = async () => { await chrome.storage.local.remove('apiKey'); await chrome.storage.local.set({ hasKey: false }); refreshStats(); };
$('test').onclick = async () => {
  const text = $('testText').value.trim();
  if (!text) return;
  if (!settings.enabled) { $('testOut').textContent = T('p_testOff', T('p_enabled')); return; }
  const ws = globalThis.jevWordStop(text, globalThis.jevWordList(settings.mute), globalThis.jevWordList(settings.allow)) || {}; // ページと同じ当たり（ミュートの語が先）
  const mw = ws.mute, aw = ws.allow;
  if (mw) { $('testOut').textContent = T('p_testMute', mw); return; }
  if (aw) { $('testOut').textContent = T('p_testAllow', aw); return; }
  $('testOut').textContent = T('p_testRunning');
  const r = await chrome.runtime.sendMessage({ type: 'test', text });
  if (!r || r.error) { $('testOut').textContent = (r && r.error) || T('p_testNoReply'); refreshStats(); return; }
  const sc = { ...r.scores, qv: r.qv || 'q2' }; // どの組の点数かの札を束に入れてから渡す（入れ忘れると q2 の鍵で読まれ、黙って「隠さない」になる）
  const q = globalThis.jevQset(sc.qv);
  const v = globalThis.jevVerdict(sc, r.topics, settings); // ページと同じ決まり（ふつうの決まり → 包み紙 → 話題の行）
  const parts = q.keys.map((c) => `${globalThis.jevCatName(sc.qv, c)} ${Math.round(sc[c] * 100)}%`);
  const tp = r.topics ? T('p_testTopics', globalThis.JEV_TOPICS.map(([k]) => `${globalThis.jevTopicLabel(k)} ${Math.round(r.topics[k] * 100)}%`).join(' / ')) : '';
  const verdictText = !v.hide ? T('p_testKeep') : v.by === 'topic' ? T('p_testHideWhy', globalThis.jevTopicWhy(v.th))
    : v.by === 'jev' ? T('p_testHide') : T('p_testHideWhy', `${globalThis.jevCatName(v.qv, v.top)} ${Math.round(v.score * 100)}%`); // 包み紙などは、決まった線で見た分類の名前と点数
  $('testOut').textContent = T('p_testResult', verdictText, parts.join(' / ')) + tp; // 差し込みを並べると Chrome が $1$2 を名前と読むので、続きはつなぐ
  refreshStats();
};
$('clear').onclick = async () => { await chrome.runtime.sendMessage({ type: 'clearCache' }); refreshStats(); };
