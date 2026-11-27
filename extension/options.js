import { DEFAULTS, DEFAULT_QUESTIONS_LIST, DEFAULT_TOPIC_QUESTIONS_LIST, DEFAULT_PAGE_QUESTIONS_LIST, PRICE_PER_MTOK, mergeSettings } from './jev.js';

const $ = (id) => document.getElementById(id);
const T = globalThis.jevT;
const L = (k, fb, ...args) => T(k, ...args) || fb;
globalThis.jevApplyI18n(document);

const extName = T('extName') || chrome.runtime.getManifest().name;
document.title = $('pageTitle').textContent = L('ui_optionsTitle', `${extName} 設定`, extName);

const fbUrl = T('ui_feedbackUrl');
if (fbUrl && $('feedbackLink')) $('feedbackLink').href = fbUrl;

let settings = { ...DEFAULTS };

async function save(patch) {
  settings = { ...settings, ...patch };
  settings.siSeen = globalThis.JEV_DEFAULT_SITES;
  settings.exSeen = globalThis.JEV_DEFAULT_EXCLUDE;
  await chrome.storage.local.set({ settings });
}

// ---- タブ切り替え（基本設定 ↔ 高度な設定 ↔ itoyomiについて） ----
function setTab(name) {
  for (const btn of document.querySelectorAll('.tab-btn')) {
    const on = btn.dataset.tab === name;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-selected', String(on));
  }
  $('tab-criteria').hidden = name !== 'criteria';
  $('tab-advanced').hidden = name !== 'advanced';
  $('tab-privacy').hidden = name !== 'privacy';
}
for (const btn of document.querySelectorAll('.tab-btn')) {
  btn.onclick = () => setTab(btn.dataset.tab);
}

// ---- 単語ブロック入力 ----
function renderWordBlocks(itemsId, words, field) {
  const container = $(itemsId);
  const delText = L('ui_delete', '削除');
  container.replaceChildren(...words.map((w, idx) => {
    const row = Object.assign(document.createElement('div'), { className: 'word-block' });
    const span = Object.assign(document.createElement('span'), { className: 'word-text', textContent: w });
    const del = Object.assign(document.createElement('button'), { type: 'button', className: 'word-del', textContent: '×', title: delText });
    del.setAttribute('aria-label', `${delText}: ${w}`);
    del.onclick = () => {
      const next = settings[field].filter((_, i) => i !== idx);
      renderWordBlocks(itemsId, next, field);
      save({ [field]: next });
    };
    row.append(span, del);
    return row;
  }));
}

function setupWordBlocks(itemsId, inputId, field, normalize) {
  const input = $(inputId);
  const commit = (refocus) => {
    const raw = input.value.trim();
    if (!raw) return;
    const prev = settings[field] || [];
    const next = normalize([...prev, raw]);
    const added = next.length > prev.length;
    const dup = prev.some((w) => w.toLowerCase() === raw.toLowerCase());
    if (added) {
      input.value = '';
      renderWordBlocks(itemsId, next, field);
      save({ [field]: next });
    } else if (dup) {
      input.value = '';
    }
    if (refocus) input.focus();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      commit(true);
    }
  });
  input.addEventListener('blur', () => commit(false));
}

// ---- 縦型 ANSI トグル部品（2段階／3段階共通） ----
const ROW_H = 22;
function createVerticalToggle(options, onChange) {
  const root = Object.assign(document.createElement('div'), { className: 'vtoggle' });
  const rail = Object.assign(document.createElement('div'), { className: 'vtoggle-rail' });
  rail.style.height = `${options.length * ROW_H}px`;

  options.forEach((opt, i) => {
    const stop = Object.assign(document.createElement('span'), { className: 'vtoggle-stop' });
    stop.dataset.tier = opt.tier;
    stop.style.top = `${i * ROW_H + ROW_H / 2}px`;
    rail.append(stop);
  });

  const thumb = Object.assign(document.createElement('div'), { className: 'vtoggle-thumb' });
  rail.append(thumb);

  const labels = Object.assign(document.createElement('div'), { className: 'vtoggle-labels' });
  const btns = options.map((opt) => {
    const btn = Object.assign(document.createElement('button'), {
      type: 'button',
      className: 'vtoggle-opt',
      textContent: opt.label,
    });
    btn.onclick = () => { setValue(opt.value); onChange(opt.value); };
    labels.append(btn);
    return btn;
  });

  rail.onclick = (e) => {
    const rect = rail.getBoundingClientRect();
    const idx = Math.max(0, Math.min(options.length - 1, Math.floor((e.clientY - rect.top) / ROW_H)));
    setValue(options[idx].value);
    onChange(options[idx].value);
  };

  function setValue(val) {
    let idx = options.findIndex((o) => o.value === val);
    if (idx < 0) idx = options.length - 1;
    thumb.style.top = `${idx * ROW_H + ROW_H / 2}px`;
    thumb.dataset.tier = options[idx].tier;
    btns.forEach((b, i) => b.classList.toggle('active', i === idx));
  }

  root.append(rail, labels);
  return { el: root, setValue };
}

// ---- 隠し方（2段階縦トグル） ----
const modeToggle = createVerticalToggle(
  [
    { value: 'remove', label: L('ui_modeRemove', '非表示'), tier: 'high' },
    { value: 'collapse', label: L('ui_modeCollapse', '折りたたむ'), tier: 'low' },
  ],
  (val) => save({ mode: val, modeUser: true }),
);
$('modeToggle').append(modeToggle.el);

// ---- 話題で隠す（2段階／3段階縦トグル） ----
const TOPIC_TIER = { hide: 'high', strict: 'mid', off: 'low' };
const topicToggles = new Map();
for (const [k] of globalThis.JEV_TOPICS) {
  const name = globalThis.jevTopicRow(k);
  const modes = [...globalThis.jevTopicModes(k), 'off'];
  const opts = modes.map((v) => ({
    value: v,
    label: globalThis.jevTopicModeName(v),
    tier: TOPIC_TIER[v] || 'low',
  }));
  const toggle = createVerticalToggle(opts, (val) => save({ topics: { ...settings.topics, [k]: val } }));
  topicToggles.set(k, toggle);
  const row = Object.assign(document.createElement('div'), { className: 'trow' });
  row.append(Object.assign(document.createElement('div'), { className: 'tname', textContent: name }), toggle.el);
  $('topics').append(row);
}

// ---- 高度な設定：jev への問い一覧 ----
let draftQuestions = [];

function cloneDefaultQuestions() {
  return DEFAULT_QUESTIONS_LIST.map((q) => ({ ...q }));
}

function renderQuestions() {
  const list = $('qList');
  const delText = L('ui_delete', '削除');
  const idPh = L('ui_qIdPh', 'ID (例: attack)');
  const labelPh = L('ui_qLabelPh', '表示名 (例: 攻撃的)');
  const instrLabel = L('ui_qInstrLabel', '質問文（instructions）');
  const trueLabel = L('ui_qTrueLabel', '該当する基準（criteria.true）');
  const falseLabel = L('ui_qFalseLabel', '該当しない基準（criteria.false）');
  const unsavedText = L('ui_unsaved', '未保存の変更があります');

  list.replaceChildren(...draftQuestions.map((q, idx) => {
    const card = Object.assign(document.createElement('div'), { className: 'q-card' });

    const head = Object.assign(document.createElement('div'), { className: 'q-head' });
    const keyInput = Object.assign(document.createElement('input'), {
      type: 'text', className: 'q-key', value: q.key, placeholder: idPh,
    });
    keyInput.oninput = () => { q.key = keyInput.value; };

    const labelInput = Object.assign(document.createElement('input'), {
      type: 'text', className: 'q-label', value: q.label, placeholder: labelPh,
    });
    labelInput.oninput = () => { q.label = labelInput.value; };

    const delBtn = Object.assign(document.createElement('button'), { type: 'button', textContent: delText });
    delBtn.onclick = () => {
      draftQuestions.splice(idx, 1);
      renderQuestions();
      $('qState').textContent = unsavedText;
    };
    head.append(keyInput, labelInput, delBtn);

    const makeField = (title, value, rows, onChange) => {
      const wrap = Object.assign(document.createElement('div'), { className: 'q-field' });
      wrap.append(Object.assign(document.createElement('label'), { textContent: title }));
      const ta = Object.assign(document.createElement('textarea'), { value, rows });
      ta.oninput = () => { onChange(ta.value); };
      wrap.append(ta);
      return wrap;
    };

    card.append(
      head,
      makeField(instrLabel, q.instructions, 3, (v) => { q.instructions = v; }),
      makeField(trueLabel, q.trueCriteria, 4, (v) => { q.trueCriteria = v; }),
      makeField(falseLabel, q.falseCriteria, 4, (v) => { q.falseCriteria = v; }),
    );
    return card;
  }));
}

$('addQ').onclick = () => {
  const n = draftQuestions.length + 1;
  draftQuestions.push({
    key: `custom_${n}`,
    label: L('ui_customQDefaultLabel', `カスタム問い ${n}`, String(n)),
    instructions: 'The content is one post or comment from the web (any language). ',
    trueCriteria: '',
    falseCriteria: '',
  });
  renderQuestions();
  $('qState').textContent = L('ui_unsaved', '未保存の変更があります');
};

$('saveQ').onclick = async () => {
  const normalized = globalThis.jevCustomQuestions(draftQuestions);
  if (!normalized) {
    $('qState').textContent = L('ui_qInvalid', '有効な問い（ID と質問文）を 1 つ以上入力してください');
    return;
  }
  draftQuestions = normalized.map((q) => ({ ...q }));
  await save({ customQuestions: normalized });
  renderQuestions();
  $('qState').textContent = L('ui_qSavedCount', `保存しました（${normalized.length} 問）`, String(normalized.length));
};

$('resetQ').onclick = async () => {
  if (!confirm(L('ui_confirmResetBasic', '基本の問いをデフォルト状態に戻しますか？'))) return;
  draftQuestions = cloneDefaultQuestions();
  await save({ customQuestions: null });
  renderQuestions();
  $('qState').textContent = L('ui_qResetDone', 'デフォルト状態に戻しました');
};

// ---- 高度な設定：話題の問い（7問）・ページ種類の問い（5問） ----
function setupSimpleQuestionGroup({ listId, saveBtnId, resetBtnId, stateId, defaults, field, groupName }) {
  let draft = {};
  const loadDraft = () => {
    const saved = settings[field] || {};
    draft = Object.fromEntries(defaults.map((q) => [q.key, saved[q.key] || q.instructions]));
  };
  const render = () => {
    const instrLabel = L('ui_qInstrLabel', '質問文（instructions）');
    const unsavedText = L('ui_unsaved', '未保存の変更があります');
    $(listId).replaceChildren(...defaults.map((q) => {
      const card = Object.assign(document.createElement('div'), { className: 'q-card' });
      const head = Object.assign(document.createElement('div'), { className: 'q-head' });
      const label = field === 'customTopicQuestions' ? globalThis.jevTopicLabel(q.key) : q.label;
      const title = Object.assign(document.createElement('div'), {
        style: 'font-weight:600',
        textContent: `${label} (${q.key})`,
      });
      head.append(title);
      const wrap = Object.assign(document.createElement('div'), { className: 'q-field' });
      wrap.append(Object.assign(document.createElement('label'), { textContent: instrLabel }));
      const ta = Object.assign(document.createElement('textarea'), { value: draft[q.key] || '', rows: 4 });
      ta.oninput = () => {
        draft[q.key] = ta.value;
        $(stateId).textContent = unsavedText;
      };
      wrap.append(ta);
      card.append(head, wrap);
      return card;
    }));
  };
  $(saveBtnId).onclick = async () => {
    const map = {};
    for (const q of defaults) {
      const v = String(draft[q.key] || '').trim();
      if (!v) {
        const label = field === 'customTopicQuestions' ? globalThis.jevTopicLabel(q.key) : q.label;
        $(stateId).textContent = L('ui_qEnterInstr', `${label} の質問文を入力してください`, label);
        return;
      }
      map[q.key] = v;
    }
    await save({ [field]: map });
    $(stateId).textContent = L('ui_saved', '保存しました');
  };
  $(resetBtnId).onclick = async () => {
    if (!confirm(L('ui_confirmResetGroup', `${groupName} をデフォルト状態に戻しますか？`, groupName))) return;
    await save({ [field]: null });
    loadDraft();
    render();
    $(stateId).textContent = L('ui_qResetDone', 'デフォルト状態に戻しました');
  };
  return { refresh: () => { loadDraft(); render(); } };
}

const topicQGroup = setupSimpleQuestionGroup({
  listId: 'topicQList',
  saveBtnId: 'saveTopicQ',
  resetBtnId: 'resetTopicQ',
  stateId: 'topicQState',
  defaults: DEFAULT_TOPIC_QUESTIONS_LIST,
  field: 'customTopicQuestions',
  groupName: L('ui_qGroupTopics', '「話題で隠す」の問い（7問）'),
});

const pageQGroup = setupSimpleQuestionGroup({
  listId: 'pageQList',
  saveBtnId: 'savePageQ',
  resetBtnId: 'resetPageQ',
  stateId: 'pageQState',
  defaults: DEFAULT_PAGE_QUESTIONS_LIST,
  field: 'customPageQuestions',
  groupName: L('ui_qGroupPages', '「ページの種類」を判定する問い（5問）'),
});

// ---- itoyomi を使わない URL（サイト） ----
const DEFAULT_EXCLUDE_SET = new Set(globalThis.JEV_DEFAULT_EXCLUDE);

function parseHost(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    return u.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

function renderExclude() {
  const userHosts = settings.exclude.filter((h) => !DEFAULT_EXCLUDE_SET.has(h));
  const defaultHosts = settings.exclude.filter((h) => DEFAULT_EXCLUDE_SET.has(h));
  const delText = L('ui_delete', '削除');
  const makePill = (h) => {
    const row = Object.assign(document.createElement('div'), { className: 'word-block' });
    const span = Object.assign(document.createElement('span'), { className: 'word-text', textContent: h });
    const del = Object.assign(document.createElement('button'), { type: 'button', className: 'word-del', textContent: '×', title: delText });
    del.setAttribute('aria-label', `${delText}: ${h}`);
    del.onclick = () => {
      const next = settings.exclude.filter((x) => x !== h);
      save({ exclude: next }).then(renderExclude);
    };
    row.append(span, del);
    return row;
  };
  $('excludeUserItems').replaceChildren(...userHosts.map(makePill));
  $('excludeDefaultItems').replaceChildren(...defaultHosts.map(makePill));
  $('excludeDefaultSummary').textContent = L('ui_excludeDefaults', `既定の対象外サイト（${defaultHosts.length} 件：メール・銀行・AI チャットなど）`, String(defaultHosts.length));
}

function setupExcludeInput() {
  const input = $('excludeInput');
  const commit = (refocus) => {
    const host = parseHost(input.value);
    if (!host) return;
    if (!settings.exclude.includes(host)) {
      const next = [host, ...settings.exclude];
      input.value = '';
      save({ exclude: next }).then(renderExclude);
    } else {
      input.value = '';
    }
    if (refocus) input.focus();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      commit(true);
    }
  });
  input.addEventListener('blur', () => commit(false));
}
setupExcludeInput();

// ---- 使うサイト（指定したサイトだけで動かすモード） ----
function renderSites() {
  const delText = L('ui_delete', '削除');
  const makePill = (h) => {
    const row = Object.assign(document.createElement('div'), { className: 'word-block' });
    const span = Object.assign(document.createElement('span'), { className: 'word-text', textContent: h });
    const del = Object.assign(document.createElement('button'), { type: 'button', className: 'word-del', textContent: '×', title: delText });
    del.setAttribute('aria-label', `${delText}: ${h}`);
    del.onclick = () => {
      const next = settings.sites.filter((x) => x !== h);
      save({ sites: next, sitesUser: true }).then(renderSites);
    };
    row.append(span, del);
    return row;
  };
  $('sitesItems').replaceChildren(...(settings.sites || []).map(makePill));
}

function setupSitesInput() {
  const input = $('sitesInput');
  const commit = (refocus) => {
    const host = parseHost(input.value);
    if (!host) return;
    const prev = settings.sites || [];
    if (!prev.includes(host)) {
      const next = [host, ...prev];
      input.value = '';
      save({ sites: next, sitesUser: true }).then(renderSites);
    } else {
      input.value = '';
    }
    if (refocus) input.focus();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      commit(true);
    }
  });
  input.addEventListener('blur', () => commit(false));
}
setupSitesInput();

$('modeAll').onchange = () => { if ($('modeAll').checked) save({ generic: true }).then(show); };
$('modeSites').onchange = () => { if ($('modeSites').checked) save({ generic: false }).then(show); };

// ---- 高度な設定：使用モデル（model） ----
$('saveModel').onclick = async () => {
  const v = $('modelInput').value.trim();
  if (!v) {
    $('modelState').textContent = L('ui_modelEmpty', 'モデル名を入力してください（例: jev-latest）');
    return;
  }
  await save({ model: v });
  $('modelState').textContent = L('ui_modelSaved', `保存しました（${v}）`, v);
};
$('resetModel').onclick = async () => {
  await save({ model: DEFAULTS.model });
  $('modelInput').value = DEFAULTS.model;
  $('modelState').textContent = L('ui_modelReset', `既定（${DEFAULTS.model}）に戻しました`, DEFAULTS.model);
};

// ---- 今日の使用量 ----
function renderUsageMeter(ratio, unlimited) {
  const fill = $('statMeterFill');
  if (unlimited) {
    fill.style.width = '0%';
    $('statMeterPct').textContent = L('ui_unlimited', '無制限');
    return;
  }
  const pct = Math.max(0, Math.min(100, Number.isFinite(ratio) ? ratio * 100 : 0));
  const lv = pct > 75 ? '4' : pct > 50 ? '3' : pct > 25 ? '2' : '1';
  fill.dataset.lv = lv;
  fill.style.width = `${pct.toFixed(2)}%`;
  $('statMeterPct').textContent = `${Math.round(pct)}%`;
}

async function showStats() {
  try {
    const r = await chrome.runtime.sendMessage({ type: 'stats' });
    if (!r || !r.stats) return;
    const s = r.stats;
    const calls = r.hasKey ? (s.calls || 0) : (s.relayCalls || 0);
    const tok = r.hasKey ? (s.inTok || 0) : (s.relayTok || s.inTok || 0);
    const usd = `$${((tok / 1e6) * PRICE_PER_MTOK).toFixed(4)}`;
    const hasLimit = typeof r.limit === 'number' && r.limit > 0;
    const unlimited = r.hasKey && !hasLimit;
    const ratio = unlimited ? 0 : (!r.hasKey && r.budget !== null ? Math.max(calls / r.limit, 1 - r.budget) : calls / r.limit);
    renderUsageMeter(ratio, unlimited);
    const unlimLabel = L('ui_unlimited', '無制限');
    $('statCalls').textContent = unlimited ? `${calls.toLocaleString()} / ${unlimLabel}` : `${calls.toLocaleString()} / ${r.limit.toLocaleString()}`;
    $('statHidden').textContent = L('ui_countUnit', `${(s.hidden || 0).toLocaleString()} 件`, (s.hidden || 0).toLocaleString());
    $('statTok').textContent = tok.toLocaleString();
    const cachedStr = (r.cached || 0).toLocaleString();
    $('statMeta').textContent = r.hasKey
      ? L('ui_approxUsdCache', `約 ${usd} / キャッシュ ${cachedStr}`, usd, cachedStr)
      : (r.budget !== null ? L('ui_budgetLeft', `残り ${Math.round(r.budget * 100)}%`, String(Math.round(r.budget * 100))) : L('ui_cacheLabel', `キャッシュ ${cachedStr}`, cachedStr));
    const routeLabel = r.hasKey
      ? L('ui_routeDirect', '経路：自分の TypeSafe API キー（直接送信）')
      : L('ui_routeRelay', '経路：無料枠（中継サーバー）');
    $('statNote').textContent = r.pauseMsg ? `${routeLabel} / ${r.pauseMsg}` : routeLabel;
    $('limitRow').hidden = !r.hasKey;
    if (document.activeElement !== $('dailyLimitInput')) {
      $('dailyLimitInput').value = settings.dailyLimit > 0 ? String(settings.dailyLimit) : '';
    }
  } catch {
    $('statNote').textContent = L('ui_statsErr', '使用量を取得できませんでした');
  }
}
$('refreshStats').onclick = showStats;
$('saveDailyLimit').onclick = async () => {
  const raw = $('dailyLimitInput').value.trim();
  if (!raw || raw === '0') {
    await save({ dailyLimit: 0, limitUser: true });
    $('dailyLimitState').textContent = L('ui_dailyLimitUnlimited', '無制限に設定しました');
    showStats();
    return;
  }
  const n = globalThis.jevParseLimit(raw);
  if (!n) {
    $('dailyLimitState').textContent = L('ui_dailyLimitInvalid', '1 以上の整数を入力してください');
    return;
  }
  await save({ dailyLimit: n, limitUser: true });
  $('dailyLimitState').textContent = L('ui_dailyLimitSaved', `上限を ${n.toLocaleString()} 回に設定しました`, n.toLocaleString());
  showStats();
};

// ---- 画面反映 ----
function show() {
  modeToggle.setValue(settings.mode);
  $('badge').checked = !!settings.badge;
  $('nicoDanmaku').checked = settings.nicoDanmaku;
  $('joke').checked = !!settings.joke;
  const isAll = !!settings.generic;
  $('modeAll').checked = isAll;
  $('modeSites').checked = !isAll;
  $('excludeBox').hidden = !isAll;
  $('sitesBox').hidden = isAll;
  if (document.activeElement !== $('modelInput')) $('modelInput').value = settings.model || DEFAULTS.model;
  renderExclude();
  renderSites();
  renderWordBlocks('muteItems', settings.mute, 'mute');
  renderWordBlocks('notAttackItems', settings.notAttack, 'notAttack');
  for (const [k, toggle] of topicToggles) {
    toggle.setValue(settings.topics[k]);
  }
}

const stored = await chrome.storage.local.get('settings');
settings = mergeSettings(stored.settings);
draftQuestions = settings.customQuestions ? settings.customQuestions.map((q) => ({ ...q })) : cloneDefaultQuestions();
show();
showStats();
renderQuestions();
topicQGroup.refresh();
pageQGroup.refresh();

chrome.storage.onChanged.addListener((ch, area) => {
  if (area === 'local' && ch.settings) {
    settings = mergeSettings(ch.settings.newValue);
    show();
  }
  if (area === 'local' && (ch.apiKey || ch.stats)) {
    showStats();
  }
});

// ---- イベント ----
$('badge').onchange = (e) => save({ badge: e.target.checked });
$('nicoDanmaku').onchange = (e) => save({ nicoDanmaku: e.target.checked });
$('joke').onchange = (e) => save({ joke: e.target.checked });

setupWordBlocks('muteItems', 'muteInput', 'mute', globalThis.jevMuteWords);
setupWordBlocks('notAttackItems', 'notAttackInput', 'notAttack', globalThis.jevNotAttackWords);

async function runTest(textId, outId) {
  const text = $(textId).value.trim();
  if (!text) return;
  const out = $(outId);
  if (!settings.enabled) { out.textContent = T('p_testOff', T('p_enabled')); return; }
  const ws = globalThis.jevWordStop(text, globalThis.jevWordList(settings.mute), globalThis.jevWordList(settings.allow)) || {};
  if (ws.mute) { out.textContent = T('p_testMute', ws.mute); return; }
  if (ws.allow) { out.textContent = T('p_testAllow', ws.allow); return; }
  out.textContent = T('p_testRunning');
  const r = await chrome.runtime.sendMessage({ type: 'test', text });
  if (!r || r.error) { out.textContent = (r && r.error) || T('p_testNoReply'); return; }
  const sc = { ...r.scores, qv: r.qv || 'q2' };
  const v = globalThis.jevVerdict(sc, r.topics, settings);
  const keys = sc.qv === 'custom'
    ? Object.keys(sc).filter((k) => k !== 'qv' && typeof sc[k] === 'number')
    : globalThis.jevQset(sc.qv).keys;
  const parts = keys.map((c) => `${globalThis.jevCatName(sc.qv, c, false, settings.customQuestions)} ${Math.round(sc[c] * 100)}%`);
  const tp = r.topics ? T('p_testTopics', globalThis.JEV_TOPICS.map(([k]) => `${globalThis.jevTopicLabel(k)} ${Math.round(r.topics[k] * 100)}%`).join(' / ')) : '';
  const verdictText = !v.hide ? T('p_testKeep') : v.by === 'topic' ? T('p_testHideWhy', globalThis.jevTopicWhy(v.th))
    : v.by === 'jev' ? T('p_testHide') : T('p_testHideWhy', `${globalThis.jevCatName(v.qv, v.top, false, settings.customQuestions)} ${Math.round(v.score * 100)}%`);
  out.textContent = T('p_testResult', verdictText, parts.join(' / ')) + tp;
}

$('test').onclick = () => runTest('testText', 'testOut');
$('advTest').onclick = () => runTest('advTestText', 'advTestOut');
