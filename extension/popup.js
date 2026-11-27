import { DEFAULTS, mergeSettings } from './jev.js';

const $ = (id) => document.getElementById(id);
const T = globalThis.jevT, TN = globalThis.jevTn;
globalThis.jevApplyI18n(document); // html の文をブラウザの言語で埋める（日本語なら今のまま）

const LEVEL_THRESHOLDS = [0.7, 0.5, 0.3]; // 0: 緩い / 1: 標準 / 2: 厳しい
const thresholdToLevel = (th) => (th >= 0.6 ? 0 : th <= 0.4 ? 2 : 1);
function syncLevel(th) {
  const lv = thresholdToLevel(th);
  $('level').value = lv;
  $('levelThumb').dataset.pos = String(lv);
  for (const btn of document.querySelectorAll('[data-level]')) {
    btn.classList.toggle('active', Number(btn.dataset.level) === lv);
  }
}

let settings = { ...DEFAULTS };
document.title = $('name').textContent = T('extName') || chrome.runtime.getManifest().name;

async function save(patch) {
  settings = { ...settings, ...patch };
  settings.siSeen = globalThis.JEV_DEFAULT_SITES;
  settings.exSeen = globalThis.JEV_DEFAULT_EXCLUDE;
  await chrome.storage.local.set({ settings });
}

function show() {
  const agreed = globalThis.jevConsented(settings);
  $('consent').hidden = agreed;
  $('main').hidden = $('enabledRow').hidden = !agreed;
  $('consentChanged').hidden = !globalThis.jevConsentOld(settings);
  $('enabled').checked = settings.enabled;
  syncLevel(settings.threshold);
  if (tabHost) {
    $('siteRow').hidden = false;
    const hit = excludeHit(tabHost);
    $('siteName').textContent = hit && hit !== tabHost ? T('p_siteIncl', hit, tabHost) : tabHost;
    const [before, after = ''] = T('p_siteOff', '\u0000').split('\u0000');
    $('siteBefore').textContent = before;
    $('siteAfter').textContent = after;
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
  inTab = !!(await chrome.tabs.getCurrent());
} catch {}

async function showHere() {
  if (inTab || !globalThis.jevConsented(settings) || tabId === null) { $('here').hidden = true; return; }
  const [info, pong, tab] = await Promise.all([
    chrome.runtime.sendMessage({ type: 'tabInfo', tabId }).catch(() => null),
    chrome.tabs.sendMessage(tabId, { type: 'ping' }).catch(() => null),
    chrome.tabs.get(tabId).catch(() => null),
  ]);
  const t = info && info.tab;
  const state = pong && pong.ok && pong.state ? pong.state : '';
  const mins = info && info.paused ? Math.max(1, Math.ceil(info.paused / 60e3)) : 0;
  const again = !info || !info.stop ? '' : info.soft ? TN('p_softAgain', mins, mins) : mins ? TN('p_again', mins, mins) : '';
  const st = globalThis.jevState;
  const text = info && info.mark === 'off' ? st('off') : info && info.stop ? T('p_resting', info.stop) + again
    : state ? st(state) : t && t.stale ? st('stale') : tab && tab.status === 'loading' ? T('p_loading') : st('none');
  const on = state === 'on' && !(info && (info.mark || info.stop));
  $('here').hidden = false;
  $('here').className = on ? 'on' : 'no';
  $('hereState').textContent = text;
}

const stored = await chrome.storage.local.get('settings');
settings = mergeSettings(stored.settings);
if (Object.values(settings.cats).some((v) => !v)) {
  await save({ cats: globalThis.jevCats() });
}
show();
showHere();
setInterval(showHere, 1500);
chrome.storage.onChanged.addListener((ch, area) => {
  if (area === 'local' && ch.settings) {
    settings = mergeSettings(ch.settings.newValue);
    show();
    showHere();
  }
});

$('agree').onclick = () => save({ consent: true, consentVer: globalThis.JEV_CONSENT_VER }).then(() => { show(); showHere(); });
$('enabled').onchange = (e) => save({ enabled: e.target.checked });

function applyLevel(idx) {
  const th = LEVEL_THRESHOLDS[idx] ?? DEFAULTS.threshold;
  save({ threshold: th, thUser: true });
  syncLevel(th);
}
$('level').oninput = (e) => applyLevel(Number(e.target.value));
for (const btn of document.querySelectorAll('[data-level]')) {
  btn.onclick = () => applyLevel(Number(btn.dataset.level));
}

$('siteOff').onchange = (e) => {
  const name = excludeHit(tabHost) || tabHost;
  const rest = settings.exclude.filter((x) => x !== name);
  save({ exclude: e.target.checked ? [...rest, name] : rest }).then(show);
};

// 「設定」ボタンで新しいタブに設定ページ（options.html）を開く
$('openSettings').onclick = () => {
  chrome.runtime.openOptionsPage();
};

// TypeSafe API キーの読み込みと保存
async function showKey() {
  const { apiKey = '' } = await chrome.storage.local.get('apiKey');
  $('apiKey').value = apiKey;
  $('keyState').textContent = apiKey ? (T('ui_keySet') || '設定済み（直接 TypeSafe に送信）') : (T('ui_keyUnset') || '未設定（無料枠を使用）');
  $('keyState').classList.toggle('on', !!apiKey);
}
showKey();

$('saveKey').onclick = async () => {
  const val = $('apiKey').value.trim();
  await chrome.storage.local.set({ apiKey: val, hasKey: !!val });
  showKey();
  showHere();
};
