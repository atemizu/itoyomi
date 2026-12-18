import { DEFAULTS, mergeSettings, providerOf } from './jev.js';

const $ = (id) => document.getElementById(id);
const T = globalThis.jevT, TN = globalThis.jevTn;
globalThis.jevApplyI18n(document); // html の文をブラウザの言語で埋める（日本語なら今のまま）

const LEVEL_THRESHOLDS = [0.7, 0.5, 0.3]; // 0: 緩い / 1: 標準 / 2: 厳しい
const thresholdToLevel = (th) => (th >= 0.6 ? 0 : th <= 0.4 ? 2 : 1);
function syncLevel(th) {
  const lv = thresholdToLevel(th);
  $('level').value = lv;
  $('level').setAttribute('aria-valuetext', T(['ui_levelLoose', 'ui_levelStd', 'ui_levelStrict'][lv]) || String(lv)); // 読み上げは「0/1/2」でなく段階の名前
  $('levelThumb').dataset.pos = String(lv);
  for (const btn of document.querySelectorAll('[data-level]')) {
    btn.classList.toggle('active', Number(btn.dataset.level) === lv);
  }
}

let settings = { ...DEFAULTS };
document.title = $('name').textContent = chrome.runtime.getManifest().short_name || 'itoyomi';

async function save(patch) {
  settings = { ...settings, ...patch };
  settings.siSeen = globalThis.JEV_DEFAULT_SITES;
  settings.sitesUser = true; // 読み込んだ一覧（前の版の保存値は jevSites が読み替え済み）を、今の版の形として固定する
  if (settings.dailyLimit > 0) settings.limitUser = true; // 前の版から引き継いだ上限も同じ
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
    if ($('accountRow')) {
      $('accountRow').hidden = !tabAccount;
      if (tabAccount) {
        const keys = Array.isArray(tabAccount.keys) && tabAccount.keys.length ? tabAccount.keys : [tabAccount.key];
        $('accountName').textContent = tabAccount.label;
        const tpl = tabAccount.isChannel
          ? (T('p_channelOff', '\u0000') || 'このチャンネルの投稿は非表示にしない（\u0000）')
          : (T('p_accountOff', '\u0000') || '\u0000 では使わない');
        const [ab, aa = ''] = tpl.split('\u0000');
        $('accountBefore').textContent = ab;
        $('accountAfter').textContent = aa;
        $('accountOff').checked = (settings.excludeAccounts || []).some((x) => keys.includes(x));
      }
    }
  }
}

let tabHost = '', tabAccount = null, tabId = null, inTab = false;
const excludeHit = (h) => settings.exclude.find((x) => x && (h === x || h.endsWith('.' + x)));
const sitesHit = (h) => (settings.sites || []).find((x) => x && (h === x || h.endsWith('.' + x)));
try {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const u = tab && tab.url ? new URL(tab.url) : null;
  if (u && /^https?:$/.test(u.protocol)) {
    tabHost = u.hostname;
    tabAccount = globalThis.jevAccountFromUrl ? globalThis.jevAccountFromUrl(u.href) : null;
  }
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
  if (pong && pong.ok && pong.account && pong.account.key) {
    tabAccount = pong.account;
    show();
  }
  const t = info && info.tab;
  const rawState = pong && pong.ok && pong.state ? pong.state : '';
  // P-1R-3: トップが nocomment でも同サイトの枠（iframe）で判定していれば背景の t.state が 'on' になっているので稼働中として表示
  const state = (rawState === 'nocomment' || rawState === 'nocommentinc' || rawState === 'ptfail') && t && t.state === 'on' ? 'on' : rawState;
  const mins = info && info.paused ? Math.max(1, Math.ceil(info.paused / 60e3)) : 0;
  const again = !info || !info.stop ? '' : info.soft ? TN('p_softAgain', mins, mins) : mins ? TN('p_again', mins, mins) : '';
  const st = globalThis.jevState;
  // 短い休み（通信の失敗・混雑が続いて背景が 1〜5 分止まっている）: 動いているページでだけ、理由を出す（アイコンは変えない）
  const short = !!info && !info.mark && !info.stop && info.paused > 0 && !!info.pauseMsg && state === 'on';
  const text = info && info.mark === 'off' ? st('off') : info && info.stop ? T('p_resting', info.stop) + again
    : short ? T('p_resting', info.pauseMsg) + TN('p_again', mins, mins)
    : state ? st(state) : t && t.stale ? st('stale') : tab && tab.status === 'loading' ? T('p_loading')
    // 読み込み済みの http(s) のページで、ページ側が返事をしない（pong.ok が無い）: 入れる前から開いていたタブなど。読み込み直しで直らないページもあるので言い切らない
    : tabHost && !/^(chromewebstore|chrome)\.google\.com$/.test(tabHost) && tab && tab.status === 'complete' && !(pong && pong.ok) ? T('p_reloadHint') || st('none') : st('none'); // ウェブストアは拡張機能が入れないページ
  const on = state === 'on' && !(info && (info.mark || info.stop)) && !short;
  $('here').hidden = false;
  $('here').className = on ? 'on' : 'no';
  $('hereState').textContent = text;
  // 判定範囲（既定は対応サイトと使うサイトだけ）: 動いていないサイト（unlisted）では「このサイトでも動かす」、自分で足したサイトでは「使うサイトから外す」
  const added = sitesHit(tabHost), canAdd = state === 'unlisted' && !!tabHost, canRemove = !!added && !settings.generic && !canAdd;
  $('siteAddRow').hidden = !(canAdd || canRemove);
  if (canAdd || canRemove) { $('siteAdd').textContent = canAdd ? T('p_siteAdd') : T('p_siteRemove', added); $('siteAdd').dataset.act = canAdd ? 'add' : 'remove'; }
  // このページで隠した件数（ユーザーの判断で戻した。動いているときだけ。アイコンのツールチップの「隠した文」と同じ数え方: 読み込んでからの累計、同じ文は 1 つ）
  const hid = on && t && typeof t.hid === 'number' ? t.hid : null;
  $('hereCount').hidden = hid === null;
  if (hid !== null) $('hereCount').textContent = hid > 0 ? TN('p_hereHid', hid, hid) : T('p_hereHidNone');
  if ($('hereConsentRow')) $('hereConsentRow').hidden = !(state === 'consent' || !globalThis.jevConsented(settings));
}

const stored = await chrome.storage.local.get(['settings', 'scopeNotice']);
settings = mergeSettings(stored.settings);
if ($('scopeNotice')) $('scopeNotice').hidden = !stored.scopeNotice;
if ($('dismissScopeNotice')) $('dismissScopeNotice').onclick = () => { $('scopeNotice').hidden = true; chrome.storage.local.remove('scopeNotice'); };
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
if ($('hereAgree')) $('hereAgree').onclick = () => save({ consent: true, consentVer: globalThis.JEV_CONSENT_VER }).then(() => { show(); showHere(); });
if ($('openGuide')) {
  $('openGuide').onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL('options.html#about') });
}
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

let lastOff = ''; // このポップアップで外した除外の項目（すぐ入れ直したときに、同じ項目を戻すため）
$('siteOff').onchange = (e) => {
  const hit = excludeHit(tabHost);
  if (!e.target.checked && hit) lastOff = hit;
  const name = hit || (e.target.checked && lastOff ? lastOff : tabHost);
  const rest = settings.exclude.filter((x) => x !== name);
  save({ exclude: e.target.checked ? [...rest, name] : rest }).then(show);
};
if ($('accountOff')) {
  $('accountOff').onchange = (e) => {
    if (!tabAccount) return;
    const keys = Array.isArray(tabAccount.keys) && tabAccount.keys.length ? tabAccount.keys : [tabAccount.key];
    const rest = (settings.excludeAccounts || []).filter((x) => !keys.includes(x));
    const names = { ...(settings.excludeAccountNames || {}) };
    if (e.target.checked) {
      for (const k of keys) {
        if (!rest.includes(k)) rest.push(k);
        if (tabAccount.name) names[k] = tabAccount.name;
      }
    } else {
      for (const k of keys) delete names[k];
    }
    save({ excludeAccounts: rest, excludeAccountNames: names }).then(() => { show(); setTimeout(showHere, 400); });
  };
}

// ポップアップから「攻撃とみなさない語」をすぐ追加
if ($('addNotAttackQuick') && $('notAttackQuickInput')) {
  let naTimer = null;
  const showNaMsg = (msg) => {
    const el = $('notAttackQuickState');
    if (!el) return;
    el.textContent = msg;
    el.hidden = !msg;
    clearTimeout(naTimer);
    if (msg) naTimer = setTimeout(() => { el.hidden = true; }, 3000);
  };
  const commitNotAttack = async () => {
    const raw = $('notAttackQuickInput').value.trim();
    if (!raw) return;
    const cur = settings.notAttack || [];
    const one = globalThis.jevNotAttackWords([raw]);
    if (!one.length) {
      showNaMsg(T('ui_notAttackInvalid') || '30字以内・引用符や改行なしで入力してください');
      return;
    }
    const w = one[0];
    if (cur.includes(w)) {
      $('notAttackQuickInput').value = '';
      showNaMsg(T('ui_notAttackExists', w) || `「${w}」は登録済みです`);
      return;
    }
    const next = globalThis.jevNotAttackWords([...cur, w]);
    await save({ notAttack: next });
    $('notAttackQuickInput').value = '';
    showNaMsg(T('ui_notAttackAdded', w) || `「${w}」を追加しました`);
  };
  $('addNotAttackQuick').onclick = commitNotAttack;
  $('notAttackQuickInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      commitNotAttack();
    }
  });
}

// このサイトでも動かす（ホストの先頭の www. を除いて使うサイトに足す）／使うサイトから外す
$('siteAdd').onclick = () => {
  const sites = settings.sites || [];
  const next = $('siteAdd').dataset.act === 'add' ? [tabHost.replace(/^www\./, ''), ...sites.filter((x) => x !== tabHost.replace(/^www\./, ''))] : sites.filter((x) => x !== sitesHit(tabHost));
  save({ sites: next, sitesUser: true }).then(() => { show(); setTimeout(showHere, 700); });
};

// 「設定」ボタンで新しいタブに設定ページ（options.html）を開く
$('openSettings').onclick = () => {
  chrome.runtime.openOptionsPage();
};

// TypeSafe API キーの読み込みと保存（キーは背景が拡張機能の中の入れ物に置く。ページの content script から読める storage.local には置かない）
// 背景の返事の wait（入れ物を読めていない）・lost（入れ物が空でキーを読み出せない）・pending（書けていない新しいキーがある）のときは、その旨を出す
// fill = 入力欄も背景の値で書き直す（保存に失敗・保留したときは、打った値を残して状態の文だけ変える）
// キーのプレフィックスからプロバイダと既定モデルを自動判定（未一致時は null）
const detectProviderFromKey = (key) => {
  if (/^(?:AIza|AQ\.)/.test(key)) return { provider: 'google', model: 'gemini-decision-2' };
  if (/^liquid_/.test(key)) return { provider: 'liquid', model: 'd1.3-ultra' };
  if (/^ts_/.test(key)) return { provider: 'typesafe', model: 'jev-latest' };
  return null;
};
let keyInfo = null, editingKey = false;
async function showKey(fill = true) {
  const r = (keyInfo = await chrome.runtime.sendMessage({ type: 'getKey' }).catch(() => null));
  const apiKey = r && typeof r.apiKey === 'string' ? r.apiKey : '';
  if (fill) $('apiKey').value = apiKey;
  const healthy = !!apiKey && !(r && (r.pending || r.wait || r.lost));
  const pName = { liquid: 'Liquid AI', typesafe: 'TypeSafe', google: 'Google' }[providerOf(settings.model)] || 'Google';
  $('keyState').textContent = r && r.pending && r.failed ? T('p_keySaveFailed') : r && r.pending ? T('p_keyPending') : r && r.wait ? T('err_keyWait') : r && r.lost ? T('err_keyLost')
    : apiKey ? (T('ui_keySetProvider', pName) || `設定済み（直接 ${pName} に送信）`) : (T('ui_keyUnset') || '未設定（中継サーバーを使用）');
  $('keyState').classList.toggle('on', healthy);
  // API キーが保存済みのときは入力欄を隠してポップアップをすっきり保つ（「変更」で再表示）
  const hideInput = healthy && !editingKey;
  if ($('keyInputRow')) $('keyInputRow').hidden = hideInput;
  if ($('keySavedActions')) $('keySavedActions').hidden = !apiKey;
  if ($('changeKey')) $('changeKey').hidden = !hideInput;
}
showKey();

if ($('changeKey')) {
  $('changeKey').onclick = () => {
    editingKey = true;
    if ($('keyInputRow')) $('keyInputRow').hidden = false;
    if ($('changeKey')) $('changeKey').hidden = true;
    $('apiKey').focus();
    $('apiKey').select();
  };
}
$('saveKey').onclick = async () => {
  const val = $('apiKey').value.trim();
  // キーの入れ物を読めないあいだは、空の欄の保存（＝キーを消す）を受けない（欄が空に見えるだけで、保存してあるキーを消してしまわないように）
  if (!val && keyInfo && keyInfo.wait && !keyInfo.pending) { $('keyState').textContent = T('err_keyWait'); $('keyState').classList.remove('on'); return; }
  // キーのプレフィックスからプロバイダを自動判定し、現在のモデルと別プロバイダなら既定モデルへ自動切替
  let nextModel = settings.model;
  const detected = val ? detectProviderFromKey(val) : null;
  if (detected && providerOf(settings.model) !== detected.provider) {
    nextModel = detected.model;
    await save({ model: nextModel });
  }
  const r = await chrome.runtime.sendMessage({ type: 'setKey', apiKey: val, model: nextModel }).catch(() => null);
  // 判断-27: 新規キー保存時、1日の上限が未設定（limitUser 未設定かつ 0）なら安全のため既定上限 5,000 件/日を入れる（設定画面で無制限に変更可）
  if (val && r && r.ok && !settings.limitUser && !settings.dailyLimit) await save({ dailyLimit: 5000, limitUser: true });
  if (r && r.ok) editingKey = false;
  await showKey(!!(r && r.ok));
  if (!r || (!r.ok && !r.pending)) { $('keyState').textContent = T('p_keySaveFailed'); $('keyState').classList.remove('on'); } // 保存できなかった（前のキーのまま。欄の値は打ったまま）
  showHere();
};
if ($('clearKey')) {
  $('clearKey').onclick = async () => {
    if (keyInfo && keyInfo.wait && !keyInfo.pending) { $('keyState').textContent = T('err_keyWait'); $('keyState').classList.remove('on'); return; }
    const r = await chrome.runtime.sendMessage({ type: 'setKey', apiKey: '' }).catch(() => null);
    if (r && r.ok) editingKey = false;
    await showKey(!!(r && r.ok));
    if (!r || (!r.ok && !r.pending)) { $('keyState').textContent = T('p_keySaveFailed'); $('keyState').classList.remove('on'); }
    showHere();
  };
}
