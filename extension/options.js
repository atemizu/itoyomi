import { DEFAULTS, DEFAULT_QUESTIONS_LIST, DEFAULT_TOPIC_QUESTIONS_LIST, DEFAULT_PAGE_QUESTIONS_LIST, PRICE_PER_MTOK, mergeSettings, isDefaultQuestions, providerOf } from './jev.js';

const $ = (id) => document.getElementById(id);
const T = globalThis.jevT;
const L = (k, fb, ...args) => T(k, ...args) || fb;
globalThis.jevApplyI18n(document);

const extName = chrome.runtime.getManifest().short_name || 'itoyomi';
document.title = $('pageTitle').textContent = L('ui_optionsTitle', `${extName} 設定`, extName);
if ($('aboutVersion')) $('aboutVersion').textContent = `${L('ui_versionLabel', 'バージョン')}: v${chrome.runtime.getManifest().version}`;

const fbUrl = T('ui_feedbackUrl');
if (fbUrl && $('feedbackLink')) $('feedbackLink').href = fbUrl;

let settings = { ...DEFAULTS };

const BRAILLE = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
let saveAnimTimer = null, saveHideTimer = null;
function showSavedFeedback() {
  const el = $('saveToast');
  if (!el) return;
  clearInterval(saveAnimTimer);
  clearTimeout(saveHideTimer);
  el.hidden = false;
  el.classList.add('show');
  let step = 0;
  el.textContent = BRAILLE[0];
  saveAnimTimer = setInterval(() => {
    step++;
    if (step < BRAILLE.length) {
      el.textContent = BRAILLE[step];
    } else {
      clearInterval(saveAnimTimer);
      saveAnimTimer = null;
      el.textContent = L('ui_savedToast', '保存されました');
      saveHideTimer = setTimeout(() => {
        el.classList.remove('show');
        saveHideTimer = setTimeout(() => { el.hidden = true; }, 200);
      }, 2000);
    }
  }, 55);
}

async function save(patch) {
  settings = { ...settings, ...patch };
  settings.siSeen = globalThis.JEV_DEFAULT_SITES;
  settings.sitesUser = true; // 読み込んだ一覧（前の版の保存値は jevSites が読み替え済み）を、今の版の形として固定する
  if (settings.dailyLimit > 0) settings.limitUser = true; // 前の版から引き継いだ上限も同じ
  settings.exSeen = globalThis.JEV_DEFAULT_EXCLUDE;
  await chrome.storage.local.set({ settings });
  showSavedFeedback();
}

// ---- タブ切り替え（基本設定 ↔ 高度な設定 ↔ itoyomiについて） ----
const tabBtns = [...document.querySelectorAll('.tab-btn')];
function setTab(name, focus = false) {
  for (const btn of tabBtns) {
    const on = btn.dataset.tab === name;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-selected', String(on));
    btn.tabIndex = on ? 0 : -1;
    if (on && focus) btn.focus();
  }
  $('tab-criteria').hidden = name !== 'criteria';
  $('tab-advanced').hidden = name !== 'advanced';
  $('tab-privacy').hidden = name !== 'privacy';
}
if (location.hash === '#about' || location.hash === '#privacy') setTab('privacy');
else if (location.hash === '#advanced') setTab('advanced');
window.addEventListener('hashchange', () => {
  if (location.hash === '#about' || location.hash === '#privacy') setTab('privacy');
  else if (location.hash === '#advanced') setTab('advanced');
  else if (location.hash === '#basic' || location.hash === '#criteria') setTab('criteria');
});
tabBtns.forEach((btn, idx) => {
  btn.onclick = () => setTab(btn.dataset.tab);
  btn.addEventListener('keydown', (e) => {
    let next = -1;
    if (e.key === 'ArrowRight') next = (idx + 1) % tabBtns.length;
    else if (e.key === 'ArrowLeft') next = (idx - 1 + tabBtns.length) % tabBtns.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabBtns.length - 1;
    if (next >= 0) { e.preventDefault(); setTab(tabBtns[next].dataset.tab, true); }
  });
});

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
  root.setAttribute('role', 'group');
  const rail = Object.assign(document.createElement('div'), { className: 'vtoggle-rail' });
  rail.setAttribute('aria-hidden', 'true');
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
    btn.setAttribute('aria-pressed', 'false');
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
    btns.forEach((b, i) => {
      b.classList.toggle('active', i === idx);
      b.setAttribute('aria-pressed', String(i === idx));
    });
  }

  root.append(rail, labels);
  return { el: root, setValue };
}

// ---- 判定の厳しさ（ポップアップと同じ 3 段階横トグル。双方向同期） ----
const LEVEL_THRESHOLDS = [0.7, 0.5, 0.3];
const thresholdToLevel = (th) => (th >= 0.6 ? 0 : th <= 0.4 ? 2 : 1);
function syncLevelButtons(th) {
  const lv = thresholdToLevel(th);
  if ($('level')) $('level').value = String(lv);
  if ($('levelThumb')) $('levelThumb').dataset.pos = String(lv);
  for (const btn of document.querySelectorAll('.level-btn')) {
    btn.classList.toggle('active', Number(btn.dataset.level) === lv);
  }
}
function applyLevel(lv) {
  const idx = Math.max(0, Math.min(2, Number(lv)));
  const th = LEVEL_THRESHOLDS[idx] ?? DEFAULTS.threshold;
  syncLevelButtons(th);
  save({ threshold: th, thUser: true });
}
if ($('level')) $('level').oninput = (e) => applyLevel(e.target.value);
for (const btn of document.querySelectorAll('.level-btn')) {
  btn.onclick = () => applyLevel(btn.dataset.level);
}

// ---- 隠し方（2択） ----
const modeToggle = createVerticalToggle(
  [
    { value: 'remove_keep', label: L('ui_modeRemoveKeep', '消す（際どいもの・返信がある親はたたむ）'), tier: 'high' },
    { value: 'collapse', label: L('ui_modeCollapse', 'すべて1行にたたむ'), tier: 'low' },
  ],
  (val) => save({ mode: val, modeUser: true }),
);
$('modeToggle').append(modeToggle.el);

// ---- 話題で隠す（4項目の ON/OFF チェックボックス） ----
const topicChecks = new Map();
for (const [k] of globalThis.JEV_TOPICS) {
  const name = globalThis.jevTopicRow(k);
  const label = document.createElement('label');
  label.style.marginTop = topicChecks.size ? '6px' : '0';
  const chk = Object.assign(document.createElement('input'), { type: 'checkbox' });
  chk.onchange = () => save({ topics: { ...settings.topics, [k]: chk.checked ? 'hide' : 'off' } });
  topicChecks.set(k, chk);
  const span = Object.assign(document.createElement('span'), { textContent: name });
  label.append(chk, ' ', span);
  $('topics').append(label);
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
  let n = draftQuestions.length + 1;
  while (draftQuestions.some((q) => q.key === `custom_${n}`)) n++; // 追加 → 削除 → 追加で同じ ID にならないように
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
  { // 保存できないカード（ID が空・重なっている・質問文が空）に枠を付ける。保存を押すたびに全部のカードを付け直す。落ちる決まりは defaults.js の jevCustomQuestions と同じ
    const seenKeys = new Set(), cards = $('qList').querySelectorAll('.q-card');
    draftQuestions.forEach((q, i) => {
      const key = String(q.key || '').trim().replace(/[^a-zA-Z0-9_]/g, ''), bad = !key || !String(q.instructions || '').trim() || seenKeys.has(key);
      if (key && !bad) seenKeys.add(key);
      if (cards[i]) cards[i].style.outline = bad ? '2px solid var(--status-no)' : '';
    });
  }
  if (!normalized) {
    $('qState').textContent = L('ui_qInvalid', '有効な問い（ID と質問文）を 1 つ以上入力してください');
    return;
  }
  if (normalized.length < draftQuestions.length) { // ID が空・重なっている・質問文が空の問いは保存で落ちる。黙って消さず、カードを残して直してもらう
    $('qState').textContent = L('ui_qDropped', '保存できない問いがあります（枠で示したカード）。ID（半角の英数字と _）が空か重なっている、または質問文が空です。直すか削除してください');
    return;
  }
  draftQuestions = normalized.map((q) => ({ ...q }));
  // 既定と同じ内容（編集していない保存）は、カスタムの問いにしない（null = 既定）
  const same = isDefaultQuestions(normalized);
  await save({ customQuestions: same ? null : normalized });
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
      if (DEFAULT_EXCLUDE_SET.has(h) && !confirm(L('ui_confirmDelDefaultExclude', `既定の対象外サイト「${h}」を外しますか？`, h))) return;
      const next = settings.exclude.filter((x) => x !== h);
      save({ exclude: next }).then(renderExclude);
    };
    row.append(span, del);
    return row;
  };
  $('excludeUserItems').replaceChildren(...userHosts.map(makePill));
  $('excludeDefaultItems').replaceChildren(...defaultHosts.map(makePill));
  $('excludeDefaultSummary').textContent = L('ui_excludeDefaults', `既定の対象外サイト（${defaultHosts.length} 件：メール・銀行・AI チャットなど）`, String(defaultHosts.length));
  if ($('excludeAccountItems')) {
    const accs = settings.excludeAccounts || [];
    const names = settings.excludeAccountNames || {};
    const pills = accs.map((a) => {
      const label = names[a] && names[a] !== a ? `${names[a]} (${a})` : a;
      const row = Object.assign(document.createElement('div'), { className: 'word-block' });
      const span = Object.assign(document.createElement('span'), { className: 'word-text', textContent: label });
      const del = Object.assign(document.createElement('button'), { type: 'button', className: 'word-del', textContent: '×', title: delText });
      del.setAttribute('aria-label', `${delText}: ${label}`);
      del.onclick = () => {
        const nextAccs = (settings.excludeAccounts || []).filter((x) => x !== a);
        const nextNames = { ...(settings.excludeAccountNames || {}) };
        delete nextNames[a];
        save({ excludeAccounts: nextAccs, excludeAccountNames: nextNames }).then(renderExclude);
      };
      row.append(span, del);
      return row;
    });
    if (!pills.length) {
      const empty = Object.assign(document.createElement('span'), { className: 'dim', textContent: L('ui_none', 'なし') });
      $('excludeAccountItems').replaceChildren(empty);
    } else {
      $('excludeAccountItems').replaceChildren(...pills);
    }
  }
}
if ($('resetDefaultExclude')) {
  $('resetDefaultExclude').onclick = () => {
    const merged = [...new Set([...settings.exclude, ...globalThis.JEV_DEFAULT_EXCLUDE])];
    save({ exclude: merged }).then(renderExclude);
  };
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

// 判定範囲: 選んだ印（scopeUser）を付けて保存する（印の無い保存値は、新しい既定 = 対応サイトと使うサイトだけ、として読む）
$('modeAll').onchange = () => { if ($('modeAll').checked) save({ generic: true, scopeUser: true }).then(show); };
$('modeSites').onchange = () => { if ($('modeSites').checked) save({ generic: false, scopeUser: true }).then(show); };

// ---- 高度な設定：使用モデル（プロバイダ / model） ----
function syncProviderButtons(model) {
  const activeP = providerOf(model || DEFAULTS.model);
  for (const btn of document.querySelectorAll('[data-provider]')) {
    const on = btn.dataset.provider === activeP;
    btn.classList.toggle('btn-primary', on);
    btn.setAttribute('aria-pressed', String(on));
  }
}
$('saveModel').onclick = async () => {
  const v = $('modelInput').value.trim();
  if (!v) {
    $('modelState').textContent = L('ui_modelEmpty', 'モデル名を入力してください（例: d1.3-ultra）');
    return;
  }
  if (/[\s\p{C}]/u.test(v)) {
    $('modelState').textContent = L('ui_modelInvalid', 'モデル名に空白や制御文字は使えません（例: d1.3-ultra）');
    return;
  }
  await save({ model: v });
  syncProviderButtons(v);
  $('modelState').textContent = L('ui_modelSaved', `保存しました（${v}）`, v);
};
$('resetModel').onclick = async () => {
  await save({ model: DEFAULTS.model });
  $('modelInput').value = DEFAULTS.model;
  syncProviderButtons(DEFAULTS.model);
  $('modelState').textContent = L('ui_modelReset', `既定（${DEFAULTS.model}）に戻しました`, DEFAULTS.model);
};
for (const btn of document.querySelectorAll('[data-provider]')) {
  btn.onclick = async () => {
    const v = btn.dataset.providerModel;
    $('modelInput').value = v;
    await save({ model: v });
    syncProviderButtons(v);
    $('modelState').textContent = L('ui_modelSaved', `保存しました（${v}）`, v);
  };
}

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

let limitShown = null; // 上限の欄に最後に入れた保存値
async function showStats() {
  try {
    const r = await chrome.runtime.sendMessage({ type: 'stats' });
    if (!r || !r.stats) return;
    const s = r.stats;
    const calls = r.hasKey ? (s.keyCalls || 0) : (s.relayCalls || 0); // 自分のキーの件数は、キーで送った分だけ（無料枠の分を混ぜない）
    const tok = r.hasKey ? (s.keyTok || 0) : (s.relayTok || s.inTok || 0); // 前の版の形の stats は背景の load() で数にしてある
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
      ? L('ui_routeDirect', '経路：自分の API キー（直接送信）')
      : L('ui_routeRelay', '経路：中継サーバー（キー未設定）');
    $('statNote').textContent = r.pauseMsg ? `${routeLabel} / ${r.pauseMsg}` : routeLabel;
    $('limitRow').hidden = !r.hasKey;
    const lim = settings.dailyLimit > 0 ? String(settings.dailyLimit) : '';
    if (lim !== limitShown && document.activeElement !== $('dailyLimitInput')) { // 前に欄へ入れた保存値と同じなら触らない（打ちかけの値を消さない）
      $('dailyLimitInput').value = lim;
      limitShown = lim;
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
    limitShown = null; // 保存した直後は、保存値で欄を書き直す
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
  limitShown = null;
  showStats();
};

// ---- 画面反映 ----
function show() {
  if ($('consentBanner')) $('consentBanner').hidden = globalThis.jevConsented(settings);
  syncLevelButtons(settings.threshold);
  modeToggle.setValue(settings.mode);
  $('badge').checked = !!settings.badge;
  $('nicoDanmaku').checked = settings.nicoDanmaku;
  $('ytClickbait').checked = globalThis.jevYtClickbait(settings.ytClickbait);
  const isAll = !!settings.generic;
  $('modeAll').checked = isAll;
  $('modeSites').checked = !isAll;
  $('excludeBox').hidden = false; // 除外は対応サイトにも効く。使うサイトの欄も、どちらを選んでいても見える（F-11）
  $('sitesBox').hidden = false;
  if (document.activeElement !== $('modelInput')) $('modelInput').value = settings.model || DEFAULTS.model;
  syncProviderButtons(settings.model || DEFAULTS.model);
  renderExclude();
  renderSites();
  renderWordBlocks('muteItems', settings.mute, 'mute');
  renderWordBlocks('notAttackItems', settings.notAttack, 'notAttack');
  for (const [k, chk] of topicChecks) {
    chk.checked = settings.topics[k] === 'hide';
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
  if (area === 'local' && (ch.hasKey || ch.keyRev || ch.stats)) { // キーそのものは storage に無い。有無（hasKey）と保存の回数（keyRev）の変化で
    showStats();
  }
});

// ---- イベント ----
if ($('optionsAgree')) $('optionsAgree').onclick = () => save({ consent: true, consentVer: globalThis.JEV_CONSENT_VER }).then(() => { show(); showStats(); });
$('badge').onchange = (e) => save({ badge: e.target.checked });
$('nicoDanmaku').onchange = (e) => save({ nicoDanmaku: e.target.checked });
$('ytClickbait').onchange = (e) => save({ ytClickbait: e.target.checked });

setupWordBlocks('muteItems', 'muteInput', 'mute', globalThis.jevMuteWords);
setupWordBlocks('notAttackItems', 'notAttackInput', 'notAttack', globalThis.jevNotAttackWords);

async function runTest(textId, outId, btnId) {
  const text = $(textId).value.trim();
  if (!text) return;
  const out = $(outId), btn = $(btnId);
  if (btn.disabled) return;
  btn.disabled = true; // 実行中は押せない（応答が遅いと時間切れまで 30 秒ほどかかる。連打で依頼を増やさない）
  try { await runTest1(text, out); } catch { out.textContent = T('p_testNoReply'); } finally { btn.disabled = false; }
}
async function runTest1(text, out) {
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
  const verdictText0 = !v.hide ? T('p_testKeep') : v.by === 'topic' ? T('p_testHideWhy', globalThis.jevTopicWhy(v.th))
    : v.by === 'jev' ? T('p_testHide') : T('p_testHideWhy', `${globalThis.jevCatName(v.qv, v.top, false, settings.customQuestions)} ${Math.round(v.score * 100)}%`);
  const verdictText = v.hide && v.edge && settings.mode !== 'collapse' ? T('p_testFold', verdictText0) : verdictText0; // 際どい（案 2）: 「非表示」でも 1 行にたたむことを出す（見出しでない文として判定）
  const ytCbNote = settings.ytClickbait && globalThis.jevYtClickbaitHit(text, settings.ytClickbait, settings.threshold) && !globalThis.jevNotAttackHits(text, settings.notAttack).length
    ? ' ※YouTube動画タイトルなら煽り判定で非表示' : '';
  out.textContent = T('p_testResult', verdictText, parts.join(' / ')) + tp + ytCbNote;
}

$('test').onclick = () => runTest('testText', 'testOut', 'test');
$('advTest').onclick = () => runTest('advTestText', 'advTestOut', 'advTest');
