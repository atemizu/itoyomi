import './i18n-setup.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRequest, parseAnswers, verdict, DEFAULTS, CATS, MAX_TEXT, ENDPOINT as EP } from '../jev.js';

// 返事の雛形: 中継（q2 = 今の 3 問）と、直接（q5 = 攻撃的・操作的・ごまかした攻撃。流れるコメント・配信のチャットは vp も返す）
const body = (a, d, q) => ({ model: 'jev-latest', answers: {
  attack: { type: 'noul', noul: a }, divisive: { type: 'noul', noul: d }, quarrel: { type: 'noul', noul: q },
}, usage: { input_tokens: 100, output_tokens: 3 } });
const bodyD = (a, m, w = 0.1, vp = 0.05) => ({ model: 'jev-latest', answers: {
  attack: { type: 'noul', noul: a }, manip: { type: 'noul', noul: m }, wrap: { type: 'noul', noul: w }, vp: { type: 'noul', noul: vp },
}, usage: { input_tokens: 100, output_tokens: 3 } });

test('要求は公式の形 (model/state/questions, 全部 noul)。直接の経路は新しい 3 問', () => {
  const r = buildRequest('x'.repeat(5000), 'jev-latest');
  assert.deepEqual(Object.keys(r).sort(), ['model', 'questions', 'state']);
  assert.equal(r.state.length, MAX_TEXT);
  assert.deepEqual(Object.keys(r.questions), ['attack', 'manip', 'wrap']);
  for (const c of ['attack', 'manip', 'wrap']) {
    assert.equal(r.questions[c].type, 'noul');
    assert.deepEqual(Object.keys(r.questions[c].criteria).sort(), ['false', 'true']);
  }
});

test('答えの読み取りと判定', () => {
  const s = parseAnswers(body(0.9, 0.2, 0.1));
  assert.deepEqual(s, { attack: 0.9, divisive: 0.2, quarrel: 0.1 });
  assert.deepEqual(verdict(s, DEFAULTS), { hide: true, top: 'attack', score: 0.9 });
  assert.equal(verdict(s, { ...DEFAULTS, cats: { ...DEFAULTS.cats, attack: false } }).hide, false);
  assert.equal(verdict(s, { ...DEFAULTS, threshold: 0.95 }).hide, false);
  assert.equal(DEFAULTS.threshold, 0.5);
  assert.equal(verdict(parseAnswers(body(0.5, 0, 0)), DEFAULTS).hide, true); // ちょうどしきい値
  assert.equal(verdict(parseAnswers(body(0.49, 0.2, 0.1)), DEFAULTS).hide, false);
});

test('形の違う応答は例外（黙って 0 点にしない）', () => {
  assert.throws(() => parseAnswers({}));
  assert.throws(() => parseAnswers(body(1.2, 0, 0)));
  assert.throws(() => parseAnswers(body('0.9', 0, 0)));
  const b = body(0.1, 0.1, 0.1); delete b.answers.quarrel;
  assert.throws(() => parseAnswers(b));
  const c = body(0.1, 0.1, 0.1); c.answers.attack.type = 'choice';
  assert.throws(() => parseAnswers(c));
});

// ---- 経路の切り替えと、中継のエラー → 表示・休止 ----
import { routeOf, buildFetch, relayFailure, LIMIT_RECHECK, nextRelayDay, budgetOf, newInstallId, RELAY, RELAY_JUDGE, ENDPOINT } from '../jev.js';

test('キーなしは中継、キーありは直接 TypeSafe', () => {
  assert.equal(routeOf(''), 'relay');
  assert.equal(routeOf('sk-x'), 'direct');
  const id = newInstallId();
  assert.match(id, /^[0-9a-f]{32}$/);
  const r = buildFetch('こんにちは', { apiKey: '', model: 'jev-latest', installId: id });
  assert.equal(r.url, RELAY_JUDGE);
  assert.ok(r.url.startsWith(RELAY + '/'));
  assert.deepEqual(Object.keys(r.init.headers).sort(), ['Content-Type', 'X-Install-Id']); // キーも Authorization も付けない
  assert.deepEqual(JSON.parse(r.init.body), { kind: 'base', set: 'site', text: 'こんにちは' }); // 送るのは依頼の種類・組の名前・文だけ（質問文・モデル・URL は送らない。3.2.0）
  assert.equal(r.init.credentials, 'omit');
  assert.equal(r.init.referrerPolicy, 'no-referrer');
  const d = buildFetch('こんにちは', { apiKey: 'sk-x', model: 'jev-1.14.0', installId: id });
  assert.equal(d.url, ENDPOINT);
  assert.equal(d.init.headers.Authorization, 'Bearer sk-x');
  assert.equal(d.init.headers['X-Install-Id'], undefined); // 直接のときは ID を送らない
  assert.deepEqual(Object.keys(JSON.parse(d.init.body)).sort(), ['model', 'questions', 'state']);
  assert.equal(d.init.credentials, 'omit');
});

test('中継へ送る文は 3000 字まで', () => {
  const r = buildFetch('あ'.repeat(5000), { apiKey: '', model: 'm', installId: 'a'.repeat(32) });
  assert.equal(JSON.parse(r.init.body).text.length, MAX_TEXT);
});

test('中継のエラーコード → 文言と休み方', () => {
  const now = Date.UTC(2026, 10, 11, 3, 0, 0); // 日本時間 12:00
  const untilReset = Date.UTC(2026, 10, 12, 0, 0, 5) - now; // 次の日本時間 9:00
  assert.equal(nextRelayDay(now), Date.UTC(2026, 10, 12, 0, 0, 5));
  for (const c of ['free_tier_ended', 'free_tier_unavailable']) {
    const f = relayFailure(c, 503, now);
    assert.ok(f.pause >= 10 * 60e3, c); // 10 分以上は叩かない
    assert.equal(f.retry, false);
    assert.match(globalThis.jevMsg(f.msg), /無料枠/); assert.match(globalThis.jevMsg(f.msg), /API キーを設定/);
  }
  for (const c of ['user_limit', 'ip_limit', 'ip_ids']) {
    const f = relayFailure(c, 429, now);
    assert.equal(f.pause, 60 * 60e3, c); // 戻るまで 1 時間ごとに 1 回だけ確かめる（時計のずれで丸 1 日休まない）
    assert.equal(relayFailure(c, 429, Date.UTC(2026, 10, 11, 23, 50, 0)).pause, 10 * 60e3 + 5000);
    assert.equal(f.retry, false); // 429 でも聞き直さない
    assert.match(globalThis.jevMsg(f.msg), /午前 9 時/);
  }
  assert.equal(relayFailure('upstream_error', 502, now).retry, true);
  assert.equal(relayFailure('upstream_error', 429, now).retry, true);
  assert.equal(relayFailure('upstream_unreachable', 504, now).retry, true);
  assert.deepEqual([relayFailure('bad_request', 400, now).retry, relayFailure('bad_request', 400, now).pause], [false, 0]);
  assert.ok(relayFailure('forbidden', 403, now).pause >= 10 * 60e3);
  assert.equal(relayFailure('', 500, now).retry, true); // 知らない形の 5xx は通常の聞き直し
  assert.equal(relayFailure('something_new', 418, now).retry, false);
  for (const c of ['free_tier_ended', 'free_tier_unavailable', 'user_limit', 'ip_limit', 'ip_ids', 'forbidden', 'bad_request', 'upstream_error', 'upstream_unreachable', 'x']) {
    assert.ok(globalThis.jevMsg(relayFailure(c, 500, now).msg).length > 5);
  }
});

test('無料枠の残りはヘッダから', () => {
  const h = (o) => new Headers(o);
  assert.equal(budgetOf(h({ 'x-budget-left-usd': '0.0250', 'x-budget-total-usd': '0.1' })), 0.25);
  assert.equal(budgetOf(h({ 'x-budget-left-usd': '0.0000', 'x-budget-total-usd': '0.1' })), 0);
  assert.equal(budgetOf(h({})), null);
  assert.equal(budgetOf(h({ 'x-budget-left-usd': 'x', 'x-budget-total-usd': '0.1' })), null);
});

// background.js を偽の chrome / fetch で動かして、経路・休止・表示用の値を確かめる
// 覚え書きの入れ物の偽物: rows（{ k, s } の並び）を持ち、getAll・add・clear だけ答える
function fakeIdb(rows) {
  const store = (t) => ({ getAll() { const q = {}; queueMicrotask(() => { q.result = [...rows]; t.oncomplete && t.oncomplete(); }); return q; },
    add(row) { rows.push(row); queueMicrotask(() => t.oncomplete && t.oncomplete()); }, clear() { rows.length = 0; queueMicrotask(() => t.oncomplete && t.oncomplete()); } });
  const d = { close() {}, transaction() { const t = {}; t.objectStore = () => store(t); return t; } };
  return { open() { const r = {}; queueMicrotask(() => { r.result = d; r.onsuccess && r.onsuccess(); }); return r; } };
}
async function boot({ apiKey = '', responder, settings = { consent: true }, stats, idb = 'error', more = {} }) {
  // 試しの設定の consent: true には、今の同意の版を足す（3.2.0 から版つき。古い同意を試すときは consentVer を渡す）
  const fixC = (v) => (v && v.consent === true && !('consentVer' in v) ? { ...v, consentVer: globalThis.JEV_CONSENT_VER } : v);
  const local = { apiKey, settings: fixC(settings), ...more }, session = {};
  if (stats) local.stats = stats;
  const calls = [], act = [];
  const area = (o) => ({ get: async () => ({ ...o }), set: async (v) => { Object.assign(o, v); }, remove: async (k) => { delete o[k]; } });
  let onMsg = null; const onChanged = [];
  globalThis.chrome = {
    i18n: globalThis.chrome && globalThis.chrome.i18n, // 偽の言語は引き継ぐ
    storage: { local: area(local), session: area(session), onChanged: { addListener: (f) => onChanged.push(f) } },
    runtime: { onMessage: { addListener: (f) => { onMsg = f; } }, onInstalled: { addListener() {} }, getURL: (p) => p },
    tabs: { create() {} },
    action: { setBadgeText(o) { act.push(['text', o.tabId ?? 'all', 'text' in o ? o.text : null]); }, setBadgeBackgroundColor() {}, setIcon(o) { act.push(['icon', o.tabId, o.path[16]]); }, setTitle(o) { act.push(['title', o.tabId ?? 'all', o.title]); } },
  };
  // 覚え書きは使わない。'hang' = 開く処理が成功も失敗も返さない
  globalThis.indexedDB = idb && typeof idb === 'object' ? fakeIdb(idb.rows) : { open() { const r = {}; if (idb === 'error') queueMicrotask(() => r.onerror && r.onerror()); return r; } };
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); lastReq = { url, init }; return responder(url, init, calls.length); };
  await import(`../background.js?t=${Math.random()}`);
  await new Promise((r) => setTimeout(r, 0)); // 起動の読み込み（load）を終わらせてから（入れ物が返らない試しでは、終わらないまま進む）
  const ask = (msg, url = 'https://example.org/') => new Promise((res) => onMsg(msg, { url }, res));
  const tell = async (msg, sender) => { onMsg(msg, { url: 'https://example.org/', ...sender }, () => {}); await new Promise((r) => setTimeout(r, 5)); }; // 返事の無い知らせ
  const setKey = (v) => { local.apiKey = v; for (const f of onChanged) f({ apiKey: { newValue: v } }, 'local'); };
  const setSettings = (v) => { v = fixC(v); local.settings = v; for (const f of onChanged) f({ settings: { newValue: v } }, 'local'); };
  return { ask, tell, act, calls, local, session, setKey, setSettings, onMsg: (...x) => onMsg(...x) };
}
// 偽の返事（基本の組）: 3.2.0 から、直接でも中継でも同じ組（attack・manip・wrap、流れるコメント・配信のチャットは vp も）を聞くので、同じ形で返す
let lastReq = { url: '', init: null };
const ok = (extra = {}) => new Response(JSON.stringify(bodyD(0.9, 0.1, 0.1)), { status: 200, headers: { 'content-type': 'application/json', ...extra } });
const err = (error, status) => new Response(JSON.stringify({ error, message: 'm' }), { status, headers: { 'content-type': 'application/json' } });

test('background: キーなしは中継へ、文と ID だけ', async () => {
  const b = await boot({ responder: () => ok({ 'x-budget-left-usd': '0.05', 'x-budget-total-usd': '0.1' }) });
  const r = await b.ask({ type: 'test', text: 'テストの文' });
  assert.equal(r.scores.attack, 0.9);
  assert.equal(b.calls.length, 1);
  assert.equal(b.calls[0].url, RELAY_JUDGE);
  assert.deepEqual(JSON.parse(b.calls[0].init.body), { kind: 'base', set: 'site', text: 'テストの文' });
  assert.match(b.calls[0].init.headers['X-Install-Id'], /^[0-9a-f]{32}$/);
  assert.equal(b.local.installId, b.calls[0].init.headers['X-Install-Id']);
  const s = await b.ask({ type: 'stats' });
  assert.equal(s.route, 'relay'); assert.equal(s.budget, 0.5); assert.equal(s.limit, 4000);
});

test('background: キーありは直接、中継には触れない', async () => {
  const b = await boot({ apiKey: 'sk-test', responder: () => ok() });
  await b.ask({ type: 'test', text: 'テストの文 2' });
  assert.equal(b.calls[0].url, ENDPOINT);
  assert.equal(b.calls[0].init.headers.Authorization, 'Bearer sk-test');
  const s = await b.ask({ type: 'stats' });
  assert.equal(s.route, 'direct'); assert.equal(s.limit, 20000);
});

test('background: 無料枠の終了は 1 回で止まり、長く休む。キーを入れると直ちに再開', async () => {
  const b = await boot({ responder: (url) => (url === RELAY_JUDGE ? err('free_tier_ended', 503) : ok()) });
  const r = await b.ask({ type: 'test', text: '文 A' });
  assert.match(r.error, /無料枠は終了/);
  assert.equal(b.calls.length, 1); // 503 でも聞き直さない
  const r2 = await b.ask({ type: 'test', text: '文 B' });
  assert.ok(r2.error); assert.equal(b.calls.length, 1); // 休んでいるあいだは送らない
  const s = await b.ask({ type: 'stats' });
  assert.ok(s.paused >= 10 * 60e3); assert.match(s.stats.lastError, /API キーを設定/);
  b.setKey('sk-mine');
  const r3 = await b.ask({ type: 'test', text: '文 C' });
  assert.equal(r3.scores.attack, 0.9);
  assert.equal(b.calls[1].url, ENDPOINT);
  assert.equal((await b.ask({ type: 'stats' })).stats.lastError, '');
});

test('background: 1 日の上限 (user_limit) は 429 でも聞き直さず、日本時間 9 時まで止める', async () => {
  const b = await boot({ responder: () => err('user_limit', 429) });
  const r = await b.ask({ type: 'test', text: '文 D' });
  assert.match(r.error, /午前 9 時/);
  assert.equal(b.calls.length, 1);
  const s = await b.ask({ type: 'stats' });
  assert.ok(s.paused > 0 && s.paused <= 60 * 60e3);
  assert.match(s.pauseMsg, /午前 9 時/);
  assert.equal(s.budget, 0);
});

test('background: 中継の先の一時的な失敗は聞き直す', async () => {
  const b = await boot({ responder: (u, i, n) => (n === 1 ? err('upstream_error', 502) : ok()) });
  const r = await b.ask({ type: 'test', text: '文 E' });
  assert.equal(r.scores.attack, 0.9);
  assert.equal(b.calls.length, 2);
});

test('background: 理由の分からない断りが続いたら休む（中継が消えた・404 など）', async () => {
  const b = await boot({ responder: () => new Response('not found', { status: 404 }) });
  for (const t of ['文 F', '文 G', '文 H', '文 I', '文 J']) await b.ask({ type: 'test', text: t });
  assert.equal(b.calls.length, 3); // 3 回で止まり、あとは送らない
  assert.ok((await b.ask({ type: 'stats' })).paused >= 10 * 60e3);
});

test('既定の「使わないサイト」: 新しく足した既定は古い設定にも届き、自分で外したものは戻らない', async () => {
  const { mergeSettings } = await import('../jev.js');
  const D = globalThis.JEV_DEFAULT_EXCLUDE, B = globalThis.JEV_DEFAULT_BASE;
  assert.ok(D.length > B);
  assert.deepEqual(mergeSettings(undefined).exclude, D);
  const old = mergeSettings({ exclude: ['example.com', 'claude.ai'] }); // 2.x で保存された一覧（exSeen なし）
  assert.ok(old.exclude.includes('example.com') && old.exclude.includes(D[B]) && !old.exclude.includes('mail.google.com'));
  const cur = mergeSettings({ exclude: ['example.com'], exSeen: D }); // 3.0 で保存: 外した既定は戻らない
  assert.deepEqual(cur.exclude, ['example.com']);
});

// ---- 汎用検出の最小の長さ（短い暴言は拾い、画面の部品の名前は拾わない） ----
import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';
test('汎用検出: 短い暴言は判定に回し、2〜3 字の部品名は回さない', () => {
  const src = readFileSync(new URL('../generic.js', import.meta.url), 'utf8');
  const G = vm.runInNewContext(`${src}; jevGeneric`, {});
  const CJK = /[぀-ヿ㐀-鿿가-힯ｦ-ﾟ]/;
  const ok = (text, f = 1) => {
    if (text.length < G.OPT.minChars) return false;
    const cjk = CJK.test(text);
    return G.longEnough(text.replace(/[^\p{L}]/gu, '').length, cjk ? 99 : text.split(/\s+/).length, cjk, f, G.OPT);
  };
  for (const t of ['ぶん殴るぞ！！', 'お前消えろ', 'くたばれよ', 'fuck you', 'shut up idiot', 'kill yourself', '了解です', 'ありがとう']) assert.equal(ok(t), true, t);
  for (const t of ['ホーム', '検索', 'メニュー'.slice(0, 3), '次へ', 'OK', 'Login', 'Sign in', 'Home', 'www', '草']) assert.equal(ok(t), false, t);
  // 見出し (f = 2.5) とリンクだけの文 (f = 1.6) は今までどおり厳しい
  assert.equal(ok('ぶん殴るぞ！！', 2.5), false);
  assert.equal(ok('Read more', 1.6), false);
  assert.equal(ok('もっと見る', 1.6), false);
  assert.equal(ok('大臣の発言に批判が相次ぐ', 2.5), true);
});

test('しきい値の既定は 50%。印の無い保存済みの 0.7 は既定のままと見なす', async () => {
  const { mergeSettings } = await import('../jev.js');
  assert.equal(mergeSettings(undefined).threshold, 0.5);
  assert.equal(mergeSettings({ mode: 'remove' }).threshold, 0.5);
  assert.equal(mergeSettings({ threshold: 0.7 }).threshold, 0.5); // 3.0.1 までに丸ごと保存された既定値
  assert.equal(mergeSettings({ threshold: 0.7, thUser: true }).threshold, 0.7); // 3.0.2 以降に自分で選んだ 70%
  assert.equal(mergeSettings({ threshold: 0.85 }).threshold, 0.85); // 既定と違う値は自分で選んだもの
  assert.equal(mergeSettings({ threshold: 0.3 }).threshold, 0.3);
});

test('同意の前は、ページの文も「文で試す」も一切送らない', async () => {
  const b = await boot({ responder: () => ok(), settings: {} });
  const r = await b.ask({ type: 'judge', text: 'ページの文' });
  assert.ok(r.error); assert.equal(r.fatal, true);
  assert.ok((await b.ask({ type: 'test', text: '試す文' })).error);
  assert.equal(b.calls.length, 0);
});

test('同意のあとは送る。使わないサイトからは送らない', async () => {
  const b = await boot({ responder: () => ok(), settings: { consent: true, exclude: ['example.net'] } });
  const r = await b.ask({ type: 'judge', text: 'ページの文 2' });
  assert.equal(r.scores.attack, 0.9);
  assert.equal(b.calls.length, 1);
  const r2 = await b.ask({ type: 'judge', text: 'ページの文 3' }, 'https://mail.example.net/x');
  assert.ok(r2.error); assert.equal(b.calls.length, 1);
});

test('使うサイト: 既定は対応サイト。足したものは保たれ、消した既定は戻らない', async () => {
  const { mergeSettings, DEFAULTS } = await import('../jev.js');
  const D = globalThis.JEV_DEFAULT_SITES;
  assert.deepEqual(mergeSettings(undefined).sites, D);
  assert.ok(D.includes('x.com') && D.includes('youtube.com') && D.includes('nicovideo.jp') && D.includes('reddit.com'));
  assert.deepEqual(mergeSettings({ sites: ['example.org'], siSeen: D }).sites, ['example.org']);
  assert.equal(DEFAULTS.consent, false);
});

test('オフの間は、ページの文も「文で試す」も一切送らない', async () => {
  const b = await boot({ responder: () => ok(), settings: { consent: true, enabled: false } });
  const r = await b.ask({ type: 'test', text: '試す文' });
  assert.match(r.error, /オフの間は判定しません/);
  assert.ok((await b.ask({ type: 'judge', text: 'ページの文' })).error);
  assert.equal(b.calls.length, 0);
});

// ----
import { mergeSettings } from '../jev.js';





test('ミュートの語: 2 字以上・部分一致・英字は大小を区別しない', async () => {
  const W = globalThis.jevMuteWords, H = globalThis.jevMuteHit;
  assert.deepEqual(W([' ネタバレ ', 'a', '', 'ネタバレ', 'Final', 5]), ['ネタバレ', 'Final']);
  assert.deepEqual(W(undefined), []);
  assert.equal(W(Array.from({ length: 300 }, (_, i) => `語${i}`)).length, 200);
  assert.equal(H('最終回の FINAL シーンが', ['ネタバレ', 'final']), 'final');
  assert.equal(H('これはネタバレです', ['ネタバレ']), 'ネタバレ');
  assert.equal(H('関係ない文', ['ネタバレ']), '');
  assert.equal(H('何でも', []), '');
  assert.deepEqual(mergeSettings({ mute: ['x', 'ネタバレ'] }).mute, ['ネタバレ']);
  assert.deepEqual(mergeSettings().mute, []);
});


// ---- 話題のチェックリスト（試作） ----
import { TOPICS, TOPIC_QUESTIONS, buildTopicRequest, parseTopics, QUESTIONS as Q3 } from '../jev.js';
const tbody = (v) => ({ model: 'jev-latest', answers: Object.fromEntries(TOPICS.map((k) => [k, { type: 'noul', noul: v[k] ?? 0.1 }])), usage: { input_tokens: 300 } });

test('話題: 問いは 7 つ（t5 で gossip を外した）、文は post の欄。今の 3 問の依頼は変わらない', () => {
  assert.deepEqual(TOPICS, ['celeb', 'politics', 'social', 'conspiracy', 'lewd', 'lump', 'spam']);
  const r = buildTopicRequest('あ'.repeat(4000), 'jev-latest');
  assert.equal(r.state.post.length, 3000);
  assert.deepEqual(Object.keys(r.questions), TOPICS);
  for (const k of TOPICS) { assert.equal(r.questions[k].type, 'noul'); assert.match(r.questions[k].instructions, /`post`/); assert.equal(r.questions[k].criteria, undefined); }
  assert.deepEqual(Object.keys(Q3), ['attack', 'divisive', 'quarrel']); // 中継が写す 3 問には足していない
  assert.deepEqual(Object.keys(buildRequest('x', 'm').questions), ['attack', 'manip', 'wrap']); // 直接の経路の 3 問の依頼
  assert.equal(parseTopics(tbody({ lewd: 0.9 })).lewd, 0.9);
  assert.throws(() => parseTopics({ answers: { celeb: { type: 'noul', noul: 0.5 } } }), (e) => /読めません/.test(globalThis.jevMsg(e.m)));
});

// 問いの文・並びを変えたのに TOPIC_VERSION を上げ忘れると、古い問いの答え（覚え書き）と混ざる。
// 問いを変えたら: jev.js の TOPIC_VERSION を上げ、下の表に新しい版の行を足す（古い行は消さない）。
test('話題: 問いを変えたら版を上げる（上げ忘れを止める）', async () => {
  const PIN = { t2: 'fe315a54058fbe95', t3: '61c9cdd6fdacc42b', t4: '8598f91800f31fe3', t5: '75f7187c9c26c539', t6: '079ebec474e3ec61' };
  const { TOPIC_VERSION } = await import('../jev.js');
  const { createHash } = await import('node:crypto');
  const h = createHash('sha256').update(JSON.stringify(TOPIC_QUESTIONS)).digest('hex').slice(0, 16);
  assert.equal(PIN[TOPIC_VERSION], h, `話題の問いが変わっています。TOPIC_VERSION を上げて、PIN に '${h}' を足してください`);
});

test('話題: 丸ごと隠す・攻撃的な文を隠す・切。当たった中で点数のいちばん高い話題を返す', () => {
  const H = globalThis.jevTopicHit, S = globalThis.jevTopicSet;
  const calm = { attack: 0.05, divisive: 0.1, quarrel: 0.02 }, mild = { attack: 0.55, divisive: 0.1, quarrel: 0.02 };
  const t = { celeb: 0.7, politics: 0.9, social: 0.59, conspiracy: 0.1, lewd: 0.6, lump: 0.1, spam: 0.1 };
  assert.deepEqual(S(), { celeb: 'off', politics: 'off', social: 'off', conspiracy: 'off', lewd: 'off', lump: 'off', spam: 'off' });
  assert.equal(S({ celeb: 'hide', politics: 'x' }).politics, 'off');
  assert.equal(H(calm, t, S()), null); // 全部 切
  assert.deepEqual(H(calm, t, S({ celeb: 'hide' })), { topic: 'celeb', score: 0.7, mode: 'hide', cat: 'divisive', max: 0.1, qv: 'q2' });
  assert.equal(H(calm, t, S({ politics: 'strict' })), null); // 攻撃的な文を隠す: 悪意が弱すぎれば残す
  assert.deepEqual(H(mild, t, S({ politics: 'strict' })), { topic: 'politics', score: 0.9, mode: 'strict', cat: 'attack', max: 0.55, qv: 'q2' }); // 3 問の最大がちょうど base（t5 から 0.55）
  assert.equal(H({ ...mild, attack: 0.54 }, t, S({ politics: 'strict' })), null); // base に届かない
  // 政治は「丸ごと隠す」を選べない。保存済みの hide は strict として読む（穏やかな政治の文は隠さない）
  assert.equal(S({ politics: 'hide' }).politics, 'strict');
  assert.equal(mergeSettings({ topics: { politics: 'hide' } }).topics.politics, 'strict');
  assert.equal(H(calm, t, S({ politics: 'hide' })), null);
  assert.deepEqual(globalThis.jevTopicModes('politics'), ['strict']);
  assert.deepEqual(globalThis.jevTopicModes('celeb'), ['hide', 'strict']);
  // 隠した理由の言い方: 攻撃的な文を隠す = 短い呼び名・当たった分類と点数 / 丸ごと隠す = 短い呼び名
  assert.equal(globalThis.jevTopicWhy(H({ attack: 0.1, divisive: 0.1, quarrel: 0.56 }, t, S({ politics: 'strict' }))), '政治の話・口論 56%');
  assert.equal(globalThis.jevTopicWhy(H(calm, t, S({ celeb: 'hide' }))), '話題（有名人の悪い話）');
  assert.equal(H(calm, t, S({ social: 'hide' })), null); // 0.6 に届かない
  assert.equal(H(calm, t, S({ lewd: 'hide' })).topic, 'lewd'); // ちょうど 0.6
  assert.equal(H(mild, t, S({ celeb: 'hide', politics: 'strict', lewd: 'hide' })).topic, 'politics');
  assert.equal(H(calm, null, S({ celeb: 'hide' })), null); // 話題の点数が無い（無料枠・失敗）
  assert.equal(globalThis.jevTopicsOn(S()), false);
  assert.equal(globalThis.jevTopicsOn(S({ lump: 'strict' })), true);
  assert.equal(mergeSettings({ topics: { gossip: 'hide' } }).topics.gossip, undefined); // t5 で外した話題の保存値は読まない
});

test('background: 話題は話題のどれかが入のときだけ（3.2.0 から無料枠でも）、別の依頼で聞く。話題が失敗しても 3 問の答えは返す', async () => {
  const sent = [];
  const responder = (url, init) => {
    const b = JSON.parse(init.body); sent.push(b);
    if ((b.state && b.state.post !== undefined) || b.kind === 'topic') return new Response(JSON.stringify(tbody({ celeb: 0.8 })), { status: 200, headers: { 'content-type': 'application/json' } });
    return ok();
  };
  // 無料枠: 話題が入なら、中継に話題の依頼も出す（中身は種類と文だけ）
  let b = await boot({ responder, settings: { consent: true, topics: { celeb: 'hide' } } });
  let r = await b.ask({ type: 'judge', text: '話題の確かめ' });
  assert.equal(r.topics.celeb, 0.8); assert.equal(b.calls.length, 2);
  assert.deepEqual(sent.map((x) => x.kind), ['base', 'topic']); assert.deepEqual(sent[1], { kind: 'topic', text: '話題の確かめ' });
  // 無料枠・話題が全部 切（既定）: 話題の依頼は出さない
  b = await boot({ responder }); sent.length = 0;
  r = await b.ask({ type: 'judge', text: '話題の確かめ' });
  assert.equal(r.topics, null); assert.equal(b.calls.length, 1);
  // 自分のキー・話題が全部 切: 聞かない
  b = await boot({ apiKey: 'k', responder }); sent.length = 0;
  r = await b.ask({ type: 'judge', text: '話題の確かめ' });
  assert.equal(r.topics, null); assert.equal(b.calls.length, 1);
  // 自分のキー・話題が入: 3 問（文そのまま）と話題（post の欄）を 1 回ずつ
  b = await boot({ apiKey: 'k', responder, settings: { consent: true, topics: { celeb: 'hide' } } }); sent.length = 0;
  r = await b.ask({ type: 'judge', text: '話題の確かめ' });
  assert.equal(r.scores.attack, 0.9); assert.equal(r.topics.celeb, 0.8); assert.equal(r.tsrc, 'new'); assert.equal(r.qv, 'q5');
  assert.equal(b.calls.length, 2);
  assert.equal(typeof sent[0].state, 'string'); // 3 問が先、話題はそのあと
  const three = sent.find((x) => typeof x.state === 'string'), seven = sent.find((x) => typeof x.state === 'object');
  assert.deepEqual(three, buildRequest('話題の確かめ', 'jev-latest')); // 3 問の依頼は、話題を入れても同じ
  assert.deepEqual(seven, buildTopicRequest('話題の確かめ', 'jev-latest'));
  r = await b.ask({ type: 'judge', text: '話題の確かめ' }); // 2 回目はどちらも覚え書きから
  assert.equal(b.calls.length, 2); assert.equal(r.src, 'bg'); assert.equal(r.tsrc, 'bg'); assert.equal(r.topics.celeb, 0.8);
  // 話題の依頼だけ失敗: 3 問の答えは返り、話題は無し
  b = await boot({ apiKey: 'k', settings: { consent: true, topics: { celeb: 'hide' } }, responder: (url, init) => (JSON.parse(init.body).state.post !== undefined ? new Response('{"detail":"x"}', { status: 400, headers: { 'content-type': 'application/json' } }) : ok()) });
  r = await b.ask({ type: 'judge', text: '話題の確かめ' });
  assert.equal(r.scores.attack, 0.9); assert.equal(r.topics, null);
});


test('background: 話題の依頼が続けて失敗しても、3 問の判定は休まない。3 問が失敗したら話題は聞かない', async () => {
  const isTopic = (init) => JSON.parse(init.body).state.post !== undefined;
  let b = await boot({ apiKey: 'k', settings: { consent: true, topics: { celeb: 'hide' } }, responder: (url, init) => (isTopic(init) ? new Response('{"detail":"x"}', { status: 400, headers: { 'content-type': 'application/json' } }) : ok()) });
  for (let i = 0; i < 8; i++) { const r = await b.ask({ type: 'judge', text: `話題だけ失敗 ${i}` }); assert.equal(r.scores.attack, 0.9); assert.equal(r.topics, null); }
  const s = await b.ask({ type: 'stats' });
  assert.equal(s.paused, 0); assert.equal(s.stats.errors, 0); assert.equal(s.stats.lastError, '');
  let topicCalls = 0;
  b = await boot({ apiKey: 'k', settings: { consent: true, topics: { celeb: 'hide' } }, responder: (url, init) => { if (isTopic(init)) { topicCalls++; return ok(); } return new Response('{"detail":"x"}', { status: 400, headers: { 'content-type': 'application/json' } }); } });
  const r = await b.ask({ type: 'judge', text: '3 問が失敗' });
  assert.ok(r.error); assert.equal(topicCalls, 0);
});

test('background: タブ別の表示。動いているタブは色つき・件数は設定が入のときだけ・オフと休みは全体の印を見せる', async () => {
  const b = await boot({ apiKey: 'k', responder: () => ok(), settings: { consent: true } });
  const last = (kind, id) => b.act.filter((a) => a[0] === kind && a[1] === id).pop();
  const top = { tab: { id: 7 }, frameId: 0, documentId: 'A' };
  await b.tell({ type: 'tab', state: 'on' }, top);
  assert.equal(last('icon', 7)[2], 'icons/icon16.png');
  await b.tell({ type: 'cnt', seen: 5, hid: 3 }, { tab: { id: 7 }, frameId: 2, documentId: 'F' }); // 枠の中の分もタブに足す
  assert.equal(last('text', 7)[2], null); // 件数のバッジは既定で切（text を省いて、全体の表示に任せる）
  assert.match(last('title', 7)[2], /動いています.*隠した文 3/);
  let r = await b.ask({ type: 'tabInfo', tabId: 7 });
  assert.deepEqual([r.tab.seen, r.tab.hid, r.tab.state, r.mark], [5, 3, 'on', '']);
  assert.equal((await b.ask({ type: 'stats' })).stats.hidden, 3); // 今日の合計にも足す（話題・ミュートの語の分も同じ知らせで来る）
  b.setSettings({ consent: true, badge: true });
  assert.equal(last('text', 7)[2], '3');
  await b.tell({ type: 'tab', state: 'on' }, top); // 同じ文書の名乗り直し（画面移動・設定の変更）: 件数は残る
  assert.equal((await b.ask({ type: 'tabInfo', tabId: 7 })).tab.hid, 3);
  await b.tell({ type: 'tab', state: 'exclude' }, { ...top, documentId: 'B' }); // 新しい文書: 0 から。動かないページは灰色
  r = await b.ask({ type: 'tabInfo', tabId: 7 });
  assert.deepEqual([r.tab.hid, r.tab.state], [0, 'exclude']);
  assert.equal(last('icon', 7)[2], 'icons/grey16.png');
  assert.match(last('title', 7)[2], /使わないサイト/);
  await b.tell({ type: 'tab', state: 'on' }, { tab: { id: 7 }, frameId: 3, documentId: 'X' }); // 枠の中からの名乗りは相手にしない
  assert.equal((await b.ask({ type: 'tabInfo', tabId: 7 })).tab.state, 'exclude');
  // 「戻る」でそのまま戻ったページ: ページの持っている累計を受け取る。今日の合計には足さない
  await b.tell({ type: 'tab', state: 'on', back: true, seen: 9, hid: 4 }, { ...top, documentId: 'A' });
  r = await b.ask({ type: 'tabInfo', tabId: 7 });
  assert.deepEqual([r.tab.seen, r.tab.hid], [9, 4]); assert.equal((await b.ask({ type: 'stats' })).stats.hidden, 3);
  // 先読みから表に出た文書のトップの枠（番号が 0 でない）は受ける。先読みの最中のものは受けない
  await b.tell({ type: 'tab', state: 'login' }, { tab: { id: 7 }, frameId: 9, frameType: 'outermost_frame', documentLifecycle: 'prerender', documentId: 'P' });
  assert.equal((await b.ask({ type: 'tabInfo', tabId: 7 })).tab.state, 'on');
  await b.tell({ type: 'tab', state: 'login' }, { tab: { id: 7 }, frameId: 9, frameType: 'outermost_frame', documentLifecycle: 'active', documentId: 'P' });
  assert.equal((await b.ask({ type: 'tabInfo', tabId: 7 })).tab.state, 'login');
  // オフ: タブ別のバッジを外して（空文字でなく、省く）、全体の OFF を見せる。絵は灰色
  await b.tell({ type: 'tab', state: 'on' }, { ...top, documentId: 'C' });
  await b.tell({ type: 'cnt', seen: 1, hid: 1 }, top);
  b.setSettings({ consent: true, badge: true, enabled: false });
  assert.equal(last('text', 'all')[2], 'OFF'); assert.equal(last('text', 7)[2], null); assert.equal(last('icon', 7)[2], 'icons/grey16.png');
  // 1 日の上限: 「休」。件数は見せない
  b.setSettings({ consent: true, badge: true, dailyLimit: 1 });
  assert.equal(last('text', 7)[2], '1');
  await b.ask({ type: 'judge', text: '上限の確かめ' });
  r = await b.ask({ type: 'judge', text: '上限の確かめ 2' });
  assert.ok(r.error);
  assert.equal(last('text', 'all')[2], '休'); assert.equal(last('text', 7)[2], null); assert.equal(last('icon', 7)[2], 'icons/grey16.png');
  assert.match(last('title', 7)[2], /休んでいます: 1 日の上限/);
  b.setSettings({ consent: true, badge: true, dailyLimit: 20000 });
  assert.equal(last('text', 'all')[2], ''); assert.equal(last('text', 7)[2], '1'); assert.equal(last('icon', 7)[2], 'icons/icon16.png');
});

test('ページの状態の言い方は、名乗る状態の全部にある', () => {
  for (const k of ['on', 'consent', 'off', 'exclude', 'unlisted', 'private', 'login', 'edit', 'stale', 'none']) assert.ok(globalThis.JEV_STATE[k]);
});

test('background: キーが通らない・残高不足・無料枠が利用できないあいだも「休」。一時的で、キーを直すと外れる', async () => {
  let b = await boot({ apiKey: 'bad', responder: () => new Response('{}', { status: 401, headers: { 'content-type': 'application/json' } }), settings: { consent: true } });
  const last = (id) => b.act.filter((a) => a[0] === 'text' && a[1] === id).pop();
  await b.tell({ type: 'tab', state: 'on' }, { tab: { id: 3 }, frameId: 0, documentId: 'A' });
  assert.ok((await b.ask({ type: 'judge', text: 'キーの確かめ' })).error);
  await new Promise((x) => setTimeout(x, 5)); // 表示の塗り直しは、返事のあと
  assert.equal(last('all')[2], '休');
  let r = await b.ask({ type: 'tabInfo', tabId: 3 });
  assert.match(r.stop, /API キーが通りません/); assert.equal(r.soft, true); assert.ok(r.paused > 9 * 60e3 && r.paused <= 10 * 60e3);
  assert.equal(b.act.filter((a) => a[0] === 'icon' && a[1] === 3).pop()[2], 'icons/grey16.png');
  b.setKey('good'); await new Promise((x) => setTimeout(x, 5));
  assert.equal(last('all')[2], ''); assert.equal((await b.ask({ type: 'tabInfo', tabId: 3 })).stop, '');
  b = await boot({ responder: () => err('free_tier_unavailable', 503), settings: { consent: true } });
  await b.ask({ type: 'judge', text: '無料枠の確かめ' });
  r = await b.ask({ type: 'tabInfo', tabId: 1 });
  assert.equal(r.mark, 'pause'); assert.equal(r.soft, true);
  b = await boot({ responder: () => err('user_limit', 429), settings: { consent: true } }); // その日のうちは戻らない休みは、一時的とは言わない
  await b.ask({ type: 'judge', text: '上限の確かめ' });
  r = await b.ask({ type: 'tabInfo', tabId: 1 });
  assert.equal(r.mark, 'pause'); assert.equal(r.soft, false);
});


test('background: 別のページへ移ったタブ（タブ別のツールチップが消えている）には、前のページの表示を塗り直さない', async () => {
  const b = await boot({ responder: () => ok(), settings: { consent: true } });
  const titles = new Map(); let gone = false;
  const set = globalThis.chrome.action.setTitle;
  globalThis.chrome.action.setTitle = (o) => { if (o.tabId) titles.set(o.tabId, o.title); set(o); };
  globalThis.chrome.action.getTitle = async ({ tabId }) => (gone && tabId === 5 ? 'itoyomi' : titles.get(tabId));
  await b.tell({ type: 'tab', state: 'on' }, { tab: { id: 5 }, frameId: 0, documentId: 'A' });
  await b.tell({ type: 'tab', state: 'on' }, { tab: { id: 6 }, frameId: 0, documentId: 'B' });
  await b.tell({ type: 'cnt', seen: 2, hid: 2 }, { tab: { id: 5 }, frameId: 0 });
  gone = true; // タブ 5 は入れないページへ移った（Chrome がタブ別の値を消した）
  const n5 = b.act.filter((a) => a[1] === 5).length;
  b.setSettings({ consent: true, badge: true }); await new Promise((x) => setTimeout(x, 10));
  assert.equal(b.act.filter((a) => a[1] === 5).length, n5); // 塗り直していない
  assert.equal((await b.ask({ type: 'tabInfo', tabId: 5 })).tab, null);
  assert.ok((await b.ask({ type: 'tabInfo', tabId: 6 })).tab);
});


// ----
import { QUESTIONS_DIRECT, QUESTION_VERSION, QUESTION_VERSION_DIRECT, QUESTIONS as Q2, RELAY_JUDGE as RJ } from '../jev.js';
const fp = async (o) => (await import('node:crypto')).createHash('sha256').update(JSON.stringify(o)).digest('hex').slice(0, 16);

test('基本の問い: 今の 3 問（中継の写しの元）は一字も変わらず、新しい 3 問は別の名前と版', async () => {
  assert.equal(QUESTION_VERSION, 'q2'); assert.equal(QUESTION_VERSION_DIRECT, 'q5');
  assert.deepEqual(Object.keys(Q2), ['attack', 'divisive', 'quarrel']);
  assert.equal(await fp(Q2), 'f51b7dda6f24f0c1');
  assert.deepEqual(Object.keys(QUESTIONS_DIRECT), ['attack', 'manip', 'wrap']);
  assert.equal(await fp(QUESTIONS_DIRECT), '169c4a9e6486e753', '自分のキーの 3 問（site）が、出どころの JSON の文と違います（写し違いか鍵の並び）');
  const J = await import('../jev.js');
  assert.equal(await fp(J.QUESTIONS_BY_KIND.nico), '099190ab18ac9ea9'); assert.equal(await fp(J.QUESTIONS_BY_KIND.live), '2255a17a709033af');
  const len = Object.fromEntries(Object.entries(QUESTIONS_DIRECT).map(([k, q]) => [k, [q.instructions.length, q.criteria.true.length, q.criteria.false.length]]));
  assert.deepEqual(len, { attack: [192, 498, 809], manip: [267, 1000, 684], wrap: [286, 889, 443] });
  for (const q of Object.values(QUESTIONS_DIRECT)) assert.equal(q.instructions.split('The content is one post').length, 2); // HEAD の 1 文は 1 回だけ
  // 中継が聞く写し（relay/src/questions.json）と一字も違わない
  const relay = JSON.parse(readFileSync(new URL('../../relay/src/questions.json', import.meta.url)));
  assert.equal(JSON.stringify(relay.QUESTIONS), JSON.stringify(Q2)); assert.equal(relay.QUESTION_VERSION, 'q2');
});

test('基本の問い: 鍵と名前の表・チェックの既定（6 つの鍵。保存された contempt は読まない）・組で選ぶ判定', () => {
  assert.deepEqual(mergeSettings({ cats: { attack: true, divisive: false, quarrel: true, contempt: false } }).cats, { attack: true, divisive: false, quarrel: true, manip: true, wrap: true, vp: true });
  assert.deepEqual(mergeSettings(undefined).cats, { attack: true, divisive: true, quarrel: true, manip: true, wrap: true, vp: true });
  const Q = globalThis.jevQset;
  assert.deepEqual(Q('q3').keys, ['attack', 'contempt', 'manip']);
  for (const x of [undefined, '', 'q9']) assert.deepEqual(Q(x).keys, ['attack', 'divisive', 'quarrel']);
  assert.equal(globalThis.jevCatName('q3', 'contempt'), '見下し'); assert.equal(globalThis.jevCatName(undefined, 'attack'), '攻撃・侮辱');
  // parseAnswers: 2 つ目を渡すとその組で読む。新しい形を q2 で読むと失敗、q2 の形を q5 で読むと失敗
  assert.deepEqual(parseAnswers(bodyD(0.2, 0.7, 0.1), Q('q5').keys), { attack: 0.2, manip: 0.7, wrap: 0.1 });
  assert.throws(() => parseAnswers(body(0.1, 0.1, 0.1), Q('q5').keys), (e) => /manip が読めません/.test(globalThis.jevMsg(e.m)));
  // verdict（ふつうの決まり）: 札 q5 の束では、操作的だけが高い文も隠す。ごまかした攻撃（wrap）はふつうの決まりの最大に入らない。札を入れ忘れると q2 の鍵で読み、隠さない（ここで止める）
  const s5 = { attack: 0.1, manip: 0.7, wrap: 0.95 };
  assert.deepEqual(verdict({ ...s5, qv: 'q5' }, DEFAULTS), { hide: true, top: 'manip', score: 0.7 });
  assert.deepEqual(verdict({ ...s5, manip: 0.1, qv: 'q5' }, DEFAULTS), { hide: false, top: 'attack', score: 0.1 });
  assert.equal(verdict(s5, DEFAULTS).hide, false);
  assert.equal(verdict({ ...s5, qv: 'q5' }, { ...DEFAULTS, cats: { ...DEFAULTS.cats, manip: false } }).hide, false);
  // 前の組 q3 の束の contempt は、もう切り替えが無いので数えない（保存された cats.contempt は読まない）
  assert.equal(verdict({ attack: 0.1, contempt: 0.7, manip: 0.1, qv: 'q3' }, DEFAULTS).hide, false);
  // attack のチェックは 2 つの経路で共有。attack が切で quarrel が入でも、直接の経路の「攻撃的」は切のまま
  const st = { ...DEFAULTS, cats: { ...DEFAULTS.cats, attack: false, quarrel: true } };
  assert.equal(verdict({ attack: 0.9, manip: 0.1, wrap: 0.1, qv: 'q5' }, st).hide, false);
  assert.equal(verdict({ attack: 0.9, divisive: 0.1, quarrel: 0.1 }, st).hide, false);
});

test('話題: 「攻撃的な文を隠す」は束の組の 3 つの最大で見る。理由はその組の名前', () => {
  const H = globalThis.jevTopicHit, S = globalThis.jevTopicSet, W = globalThis.jevTopicWhy;
  const t = { celeb: 0.1, politics: 0.9, social: 0.1, conspiracy: 0.1, lewd: 0.1, lump: 0.1, spam: 0.1 };
  // q4 の行（前の版）の束: 3 つの最大で見る（base は t5 から 0.55）
  assert.equal(W(H({ qv: 'q4', attack: 0.1, contempt: 0.56, manip: 0.05 }, t, S({ politics: 'strict' }))), '政治の話・見下し 56%');
  assert.equal(H({ qv: 'q4', attack: 0.1, contempt: 0.54, manip: 0.05 }, t, S({ politics: 'strict' })), null);
  // q5 系: 門は attack・manip の最大（wrap は入れない）
  assert.equal(W(H({ qv: 'q5n', attack: 0.56, manip: 0.1, wrap: 0.05, vp: 0.9 }, t, S({ politics: 'strict' }))), '政治の話・攻撃的 56%');
  assert.equal(W(H({ qv: 'q5', attack: 0.1, manip: 0.56, wrap: 0.05 }, t, S({ politics: 'strict' }))), '政治の話・操作的 56%');
  assert.equal(H({ qv: 'q5', attack: 0.1, manip: 0.1, wrap: 0.99 }, t, S({ politics: 'strict' })), null);
  assert.equal(W(H({ attack: 0.56, divisive: 0.1, quarrel: 0.1 }, t, S({ politics: 'strict' }))), '政治の話・攻撃・侮辱 56%');
  assert.equal(H({ qv: 'q5l', attack: 0.1, manip: 0.56, wrap: 0.05, vp: 0.1 }, t, S({ politics: 'strict' })).qv, 'q5l');
});

test('話題: 荒らし・連投の行は「丸ごと隠す」だけ。3 問の点数は見ない', () => {
  const H = globalThis.jevTopicHit, S = globalThis.jevTopicSet;
  assert.deepEqual(globalThis.jevTopicModes('spam'), ['hide']);
  assert.equal(S({ spam: 'strict' }).spam, 'off'); assert.equal(mergeSettings({ topics: { spam: 'strict' } }).topics.spam, 'off');
  assert.equal(S({ spam: 'hide' }).spam, 'hide');
  const low = { qv: 'q3', attack: 0.01, contempt: 0.01, manip: 0.01 }, t = { celeb: 0.1, politics: 0.1, social: 0.1, conspiracy: 0.1, lewd: 0.1, lump: 0.1, spam: 0.6 };
  assert.equal(globalThis.jevTopicWhy(H(low, t, S({ spam: 'hide' }))), '話題（荒らし・連投）');
  assert.equal(H(low, { ...t, spam: 0.59 }, S({ spam: 'hide' })), null);
  assert.equal(globalThis.jevTopicLabel('spam'), '荒らし・連投');
  assert.equal(TOPIC_QUESTIONS.spam.instructions.length, 889); // t5（J＋J2） assert.equal(TOPIC_QUESTIONS.spam.criteria, undefined);
});

test('background: 3.2.0 から、無料枠でも自分のキーでも同じ組・同じ札。問いの文は中継へ送らない', async () => {
  const b = await boot({ responder: () => ok(), settings: { consent: true } });
  let r = await b.ask({ type: 'judge', text: '経路の確かめ' });
  assert.deepEqual([r.src, r.qv, typeof r.scores.wrap], ['new', 'q5', 'number']);
  assert.equal(b.calls[0].url, RJ); assert.deepEqual(Object.keys(JSON.parse(b.calls[0].init.body)), ['kind', 'set', 'text']); // 中継へは種類・組の名前・文だけ
  // キーを入れても同じ組・同じモデル（jev-latest）なので、覚え書きの答えを使う
  b.setKey('k');
  r = await b.ask({ type: 'judge', text: '経路の確かめ' });
  assert.deepEqual([r.src, r.qv, b.calls.length], ['bg', 'q5', 1]);
  r = await b.ask({ type: 'judge', text: '新しい文の確かめ' });
  assert.deepEqual([r.src, r.qv, b.calls[1].url], ['new', 'q5', ENDPOINT]);
  assert.deepEqual(Object.keys(JSON.parse(b.calls[1].init.body).questions), ['attack', 'manip', 'wrap']);
});

test('background: 古い形（q2）の返事は、どちらの経路でも「manip が読めません」', async () => {
  for (const apiKey of ['k', '']) {
    const b = await boot({ apiKey, responder: () => new Response(JSON.stringify(body(0.9, 0.1, 0.1)), { status: 200, headers: { 'content-type': 'application/json' } }), settings: { consent: true } });
    const r = await b.ask({ type: 'judge', text: '古い形' });
    assert.match(r.error, /manip が読めません/, apiKey || 'relay');
  }
});

test('background: 鍵を作ったあとにキーが変わった問い合わせは、答えを覚え書きに入れない（返事の札は実際に聞いた組）', async () => {
  const hold = []; // 返事を止めておく
  const b = await boot({ responder: (url, init) => new Promise((res) => hold.push(() => { lastReq = { url, init }; res(ok()); })), settings: { consent: true } });
  const first = Array.from({ length: 6 }, (_, i) => b.ask({ type: 'judge', text: `埋める ${i}` }));
  await new Promise((x) => setTimeout(x, 10));
  assert.equal(hold.length, 6); // 同時 6 件で埋まった
  const seventh = b.ask({ type: 'judge', text: '7 件目' }); // 鍵は無料枠（q2）で作られ、順番待ち
  await new Promise((x) => setTimeout(x, 10));
  b.setKey('k'); // 順番待ちのあいだにキーを入れる
  hold.shift()(); await new Promise((x) => setTimeout(x, 10)); // 1 件返すと 7 件目が出る（キーありの経路で）
  while (hold.length) hold.shift()();
  const r7 = await seventh; await Promise.all(first);
  assert.equal(r7.qv, 'q5'); assert.equal(typeof r7.scores.wrap, 'number');
  b.setKey('');
  const again = b.ask({ type: 'judge', text: '7 件目' });
  let done = false; again.then(() => { done = true; });
  for (let i = 0; i < 300 && !done; i++) { while (hold.length) hold.shift()(); await new Promise((x) => setTimeout(x, 10)); } // 答えが来るまで、出た依頼を返し続ける
  assert.equal((await again).src, 'new'); // 古い経路（q2）の鍵に、新しい経路の答えが入っていない
});



// ---- 許可する語: AI の判定では隠さない。ミュートの語には勝たない ----
test('許可する語: 整え方と当たりはミュートの語と同じ', () => {
  assert.deepEqual(mergeSettings({ allow: [' あいミス ', 'a', 'あいミス'] }).allow, ['あいミス']);
  assert.deepEqual(mergeSettings(undefined).allow, []);
  assert.equal(globalThis.jevAllowHit('くすはらゆいと花安未羽のあいミスプレイ！', ['あいミス']), 'あいミス');
  assert.equal(globalThis.jevAllowHit('Hello AIMIS', ['aimis']), 'aimis');
  assert.equal(globalThis.jevAllowHit('関係のない文', ['あいミス']), '');
});


// ----
test('版の名前は表の 1 か所: 経路ごとの版・順・正規化。今の 3 問の組み立ては buildRequestQ2 で残す', async () => {
  const J = await import('../jev.js');
  assert.equal(globalThis.JEV_QV.relay, J.QUESTION_VERSION); assert.equal(globalThis.JEV_QV.direct, J.QUESTION_VERSION_DIRECT);
  assert.deepEqual([...globalThis.JEV_QORDER].sort(), Object.keys(globalThis.JEV_QSETS).sort()); // 表の版は全部、順に入っている
  assert.equal(globalThis.JEV_QORDER.at(-1), globalThis.JEV_QV.direct); // 直接の経路がいちばん新しい
  for (const k of Object.keys(globalThis.JEV_QSETS)) assert.ok(globalThis.JEV_QSETS[k].note, `${k} の説明（note）が無い`);
  assert.equal(globalThis.jevQvNorm('q3'), 'q3'); assert.equal(globalThis.jevQvNorm(undefined), 'q2'); assert.equal(globalThis.jevQvNorm('q9'), 'q2');
  const b = J.buildRequestQ2('x'.repeat(5000), 'm');
  assert.deepEqual(Object.keys(b.questions), ['attack', 'divisive', 'quarrel']); assert.equal(b.questions, J.QUESTIONS); assert.equal(b.state.length, MAX_TEXT);
});

test('ミュートの語と許可する語の当たりは 1 つの関数（ミュートが先・大文字小文字を区別しない）', () => {
  const S = globalThis.jevWordStop, L = globalThis.jevWordList;
  const m = L(['ネタバレ']), a = L(['AiMis', 'あいミス']);
  assert.deepEqual(S('あいミスのネタバレ', m, a), { mute: 'ネタバレ' });
  assert.deepEqual(S('hello aimis', m, a), { allow: 'AiMis' });
  assert.deepEqual(S('あいミスの話', m, a), { allow: 'あいミス' });
  assert.equal(S('関係のない文', m, a), null);
  assert.equal(S('何でも', [], []), null);
});


test('background: 鍵を作ったあとにモデルが変わった答えは覚え書きに入れない。同じ経路でキーが替わっただけなら入れる', async () => {
  const hold = [];
  // 答えが来るまで、出た依頼を返し続ける（忙しいときは、後ろの依頼が解放のあとに出るので、決まった時間では待たない）
  const drain = async (p) => { let done = false; p.then(() => { done = true; }, () => { done = true; }); for (let i = 0; i < 500 && !done; i++) { while (hold.length) hold.shift()(); await new Promise((x) => setTimeout(x, 10)); } return p; };
  const b = await boot({ apiKey: 'k', responder: (url, init) => new Promise((res) => hold.push(() => { lastReq = { url, init }; res(ok()); })), settings: { consent: true } });
  const first = Array.from({ length: 6 }, (_, i) => b.ask({ type: 'judge', text: `埋める ${i}` }));
  await new Promise((x) => setTimeout(x, 10));
  const seventh = b.ask({ type: 'judge', text: 'モデルの確かめ' });
  const eighth = b.ask({ type: 'judge', text: 'キーの確かめ' });
  await new Promise((x) => setTimeout(x, 10));
  b.setSettings({ consent: true, model: 'jev-other' }); // 順番待ちのあいだにモデルを変える
  hold.shift()(); await new Promise((x) => setTimeout(x, 10));
  while (hold.length) hold.shift()();
  await drain(seventh); await drain(Promise.all(first));
  b.setSettings({ consent: true }); // モデルを戻す
  const again = b.ask({ type: 'judge', text: 'モデルの確かめ' });
  let done = false; again.then(() => { done = true; });
  for (let i = 0; i < 300 && !done; i++) { while (hold.length) hold.shift()(); await new Promise((x) => setTimeout(x, 10)); } // 答えが来るまで、出た依頼を返し続ける（10 ms と決め打ちすると、重いときに止まる）
  assert.equal((await again).src, 'new'); // 別のモデルの答えは、元のモデルの鍵に入っていない
  // 同じ経路・同じモデルでキーだけ替わったら、覚え書きに入れる（順番待ちのあいだにキーを替える）
  await drain(eighth);
  const fill = Array.from({ length: 6 }, (_, i) => b.ask({ type: 'judge', text: `埋め直し ${i}` }));
  await new Promise((x) => setTimeout(x, 10));
  assert.equal(hold.length, 6);
  const ninth = b.ask({ type: 'judge', text: 'キーの替わり' });
  await new Promise((x) => setTimeout(x, 10));
  b.setKey('k2');
  hold.shift()(); await new Promise((x) => setTimeout(x, 10));
  while (hold.length) hold.shift()();
  await drain(ninth); await drain(Promise.all(fill));
  assert.equal((await b.ask({ type: 'judge', text: 'キーの替わり' })).src, 'bg');
});

// ----




// ----
test('種類ごとに送る問い・覚え書きの鍵・返事の札が変わる。中継へは種類ごとの組の名前を送る', async () => {
  const J = await import('../jev.js');
  const b = await boot({ apiKey: 'k', responder: () => ok(), settings: { consent: true } });
  const sent = () => JSON.parse(b.calls.at(-1).init.body);
  let r = await b.ask({ type: 'judge', text: '種類の確かめ', kind: 'nico' });
  assert.deepEqual([r.qv, r.src], ['q5n', 'new']); assert.equal(await fp(sent().questions), '099190ab18ac9ea9');
  assert.equal(typeof r.scores.vp, 'number'); // 流れるコメント（チェック切）は vp も読む
  r = await b.ask({ type: 'judge', text: '種類の確かめ', kind: 'live' });
  assert.deepEqual([r.qv, r.src], ['q5l', 'new']); assert.equal(await fp(sent().questions), '2255a17a709033af');
  r = await b.ask({ type: 'judge', text: '種類の確かめ' }); // 種類の載っていない依頼は site
  assert.deepEqual([r.qv, r.src], ['q5', 'new']); assert.equal(await fp(sent().questions), '169c4a9e6486e753');
  assert.equal(r.scores.vp, undefined); // ふつうのページでは vp を聞かない
  r = await b.ask({ type: 'judge', text: '種類の確かめ', kind: 'zzz' }); // 知らない値も site（覚え書きから）
  assert.deepEqual([r.qv, r.src, b.calls.length], ['q5', 'bg', 3]);
  r = await b.ask({ type: 'judge', text: '種類の確かめ', kind: 'nico' }); // 組ごとに 1 回だけ聞く
  assert.deepEqual([r.qv, r.src, b.calls.length], ['q5n', 'bg', 3]);
  // 今の種類: 作品の本文・辞書・wiki・チェック入の流れるコメントと配信のチャット
  for (const [kind, qv, pin] of [['fic', 'q5f', 'd44b13e8bc256c3d'], ['ref', 'q5r', 'd555d4542a1a21dd'], ['fan', 'q5g', 'a6ae520a835edcb8'], ['nicoj', 'q5nj', '27ac7365d32cef11'], ['livej', 'q5lj', 'f75dffdbd4c2ece8']]) {
    r = await b.ask({ type: 'judge', text: '種類の確かめ', kind });
    assert.deepEqual([r.qv, r.src], [qv, 'new'], kind); assert.equal(await fp(sent().questions), pin, kind);
  }
  assert.equal((await b.ask({ type: 'test', text: '試す文' })).qv, 'q5'); // 「文で試す」は site
  b.setKey('');
  for (const [kind, qv] of [['nico', 'q5n'], ['livej', 'q5lj'], ['fic', 'q5f'], ['zzz', 'q5']]) {
    r = await b.ask({ type: 'judge', text: '中継の種類の確かめ', kind }); // 中継: 種類ごとの組の名前と文だけを送り、札は同じ組
    assert.equal(r.qv, qv, kind); assert.deepEqual(sent(), { kind: 'base', set: kind === 'zzz' ? 'site' : kind, text: '中継の種類の確かめ' });
  }
  assert.equal(J.qvOf('', 'nico'), 'q5n'); assert.equal(J.qvOf('k', 'live'), 'q5l'); assert.equal(J.qvOf('', 'fic'), 'q5f');
});

test('版の順位は組で決まる。q4・q4n・q4l どうしでは控え直さない。q3 から q4n へは控え直す', async () => {
  assert.deepEqual([globalThis.jevQrank('q2'), globalThis.jevQrank('q3'), globalThis.jevQrank('q4'), globalThis.jevQrank('q4n'), globalThis.jevQrank('q4l')], [0, 1, 2, 2, 2]);
  assert.deepEqual(['q5', 'q5n', 'q5l', 'q5nj', 'q5lj', 'q5f', 'q5r', 'q5g'].map((q) => globalThis.jevQrank(q)), [3, 3, 3, 3, 3, 3, 3, 3]); // q5 系は 1 つの組
  assert.equal(globalThis.JEV_QORDER.at(-1), globalThis.JEV_QV.direct);
});

test('話題の base は 0.55（t5 から。E2）', () => {
  assert.equal(globalThis.JEV_TOPIC.base, 0.55); assert.equal(globalThis.JEV_TOPIC.hit, 0.6);
});

test('同じ順位の別の組では、話題の版が違っても控え直さない。種類の名前に Object の鍵を通さない', async () => {
  for (const k of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) assert.equal(globalThis.jevKind(k), 'site');
  assert.equal(globalThis.jevKind('nico'), 'nico');
});

// ----
const LOCALES = ['ja', 'en', 'zh_CN', 'zh_TW', 'ko', 'es', 'pt_BR', 'fr', 'de'];
const loadLoc = (l) => JSON.parse(readFileSync(new URL(`../_locales/${l}/messages.json`, import.meta.url)));
// 鍵ごとの差し込みの番号の組（文の中の $1〜$9 と、placeholders の content の番号）
const phSet = (e) => { const s = new Set(); for (const m of e.message.replace(/\$\$/g, '').matchAll(/\$([1-9])/g)) s.add(m[1]); for (const p of Object.values(e.placeholders || {})) for (const m of p.content.matchAll(/\$([1-9])/g)) s.add(m[1]); return [...s].sort().join(','); };

test('9 言語のどれにも ja と同じ鍵があり、差し込みの番号の組が同じ', () => {
  const ja = loadLoc('ja');
  for (const l of LOCALES) {
    const t = loadLoc(l);
    assert.deepEqual(Object.keys(t).sort(), Object.keys(ja).sort(), `${l} の鍵が ja と違う`);
    for (const k of Object.keys(ja)) assert.equal(phSet(t[k]), phSet(ja[k]), `${l} ${k} の差し込みが ja と違う`);
  }
});

test('文の中の $ は $$・$1〜$9・$name$ の形だけ。名前・説明・バッジの長さ', () => {
  for (const l of LOCALES) {
    const t = loadLoc(l);
    for (const [k, e] of Object.entries(t)) assert.ok(!/\$(?![1-9$]|[A-Za-z0-9_@]+\$)/.test(e.message.replace(/\$\$/g, '').replace(/\$[A-Za-z0-9_@]+\$/g, '')), `${l} ${k} に形の外の $ がある`);
    assert.ok(t.extDesc.message.length <= 132, `${l} の extDesc が 132 字を超える`);
    assert.ok(t.extName.message.length <= 75, `${l} の extName が 75 字を超える`);
    assert.ok([...t.badgePause.message].length <= 3, `${l} のバッジの印が 3 字を超える`);
    assert.ok(t.extName.message.includes('itoyomi'));
  }
});

test('html の data-i18n の鍵は、全部 messages.json にある', () => {
  const ja = loadLoc('ja');
  for (const f of ['popup.html']) {
    const h = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    for (const m of h.matchAll(/data-i18n(?:-placeholder|-title|-args)?="([^"]+)"/g)) for (const k of m[1].split(',')) assert.ok(ja[k], `${f} の ${k} が messages.json に無い`);
  }
});

test('複数形: 9 言語と ru で、1・2・1,000,000 を入れても文が空にならない', () => {
  const ja = loadLoc('ja');
  const plural = Object.keys(ja).filter((k) => k.endsWith('_one')).map((k) => k.slice(0, -4));
  assert.ok(plural.length > 10);
  for (const l of [...LOCALES, 'ru']) {
    const msgs = loadLoc(l === 'ru' ? 'en' : l); // ru の束は無い（en で出る）。ru の数の決まり（one・few・many）で選んでも空にならないこと
    if (l === 'ru') msgs.pluralLocale = { message: 'ru' };
    const i18n = globalThis.jevI18nShim(msgs, l);
    const keep = globalThis.chrome.i18n; globalThis.chrome.i18n = i18n;
    try { for (const k of plural) for (const n of [1, 2, 1000000]) assert.ok(globalThis.jevTn(k, n, n, n, n, n, n), `${l} ${k} n=${n} が空`); } finally { globalThis.chrome.i18n = keep; }
  }
});

test('ja の束と、表の日本語（defaults.js）が一致する', () => {
  const ja = loadLoc('ja'), g = (k) => ja[k] && ja[k].message;
  for (const [qv, q] of Object.entries(globalThis.JEV_QSETS)) q.keys.forEach((k, i) => { assert.equal(g(`cat_${qv}_${k}`), q.names[i], `cat_${qv}_${k}`); assert.equal(g(`catS_${qv}_${k}`), q.short[i], `catS_${qv}_${k}`); });
  for (const [k, s, l] of globalThis.JEV_TOPICS) { assert.equal(g(`topic_${k}`), s); assert.equal(g(`topicRow_${k}`), l); }
  for (const [m, v] of Object.entries(globalThis.JEV_TOPIC_MODE)) assert.equal(g(`topicMode_${m}`), v);
  for (const k of Object.keys(globalThis.JEV_STATE)) assert.equal(globalThis.jevState(k), globalThis.JEV_STATE[k], `state_${k}`);
});

test('失敗の文は値で持ち、返事の時に文にする（前の版の日本語の文字列はそのまま）', () => {
  assert.equal(globalThis.jevMsg('前の版の文'), '前の版の文');
  assert.equal(globalThis.jevMsg(globalThis.jevM('err_streak5min', [globalThis.jevM('err_badAnswer', ['contempt'])])), '応答の contempt が読めません。続いたので 5 分休みます');
  assert.equal(globalThis.jevMsg(globalThis.jevM('err_dayCapKey', [20000], 20000)), '1 日の上限 (20000 件) に達しました。今日はもう隠しません');
  assert.equal(globalThis.jevMsg(globalThis.jevM('relay_userLimit', ['9:00'])), '今日の無料枠を使い切りました。日本時間の午前 9 時に戻ります（ご自身の TypeSafe API キーを設定すれば使えます）');
  assert.equal(globalThis.jevT('p_stats_other', 3, 4, '1,000', '$0.0001', 5), '隠した投稿 3 件（今日の合計。話題・ミュートの語で隠した分も含む）・ jev への問い合わせ 4 件 ・ 入力 1,000 トークン（約 $0.0001）・ キャッシュ 5 件');
});

test('鍵の名前は Chrome が受け付ける字（英数字・_・@）だけ', () => {
  for (const l of LOCALES) for (const k of Object.keys(loadLoc(l))) assert.match(k, /^[A-Za-z0-9_@]+$/, `${l} ${k}`);
});

test('文字の $$ を使わない（差し込みの隣で Chrome が崩す。ドル記号は値に入れる）', () => {
  for (const l of LOCALES) for (const [k, e] of Object.entries(loadLoc(l))) assert.ok(!e.message.includes('$$'), `${l} ${k}`);
});

test('差し込みを $1$2 のように並べない（Chrome が名前の差し込み $1$ と読み、拡張機能を読み込めなくなる）', () => {
  for (const l of LOCALES) for (const [k, e] of Object.entries(loadLoc(l))) assert.ok(!/\$[1-9]\$/.test(e.message.replace(/\$\$/g, '\u0000')), `${l} ${k}: ${e.message}`);
});

test('一度引いた文は、getMessage が投げるようになっても出せる（読み込み直したあとの古いタブ）', () => {
  const keep = globalThis.chrome.i18n;
  const first = globalThis.jevT('label_jev', '攻撃的', 90);
  assert.equal(first, '対立的な内容を隠しました（攻撃的 90%）— クリックで表示');
  const real = keep.getMessage; keep.getMessage = () => { throw new Error('Extension context invalidated.'); }; // 同じ chrome.i18n が投げるようになる
  try {
    assert.equal(globalThis.jevT('label_jev', '見下し', 62), '対立的な内容を隠しました（見下し 62%）— クリックで表示');
    assert.equal(globalThis.jevT('label_topicHide_never_read'), ''); // 引いたことの無い文は空（札は付け替えない）
  } finally { keep.getMessage = real; }
});

// ----
test('background: 通信の失敗・返事の前の時間切れは、今日の件数にも無料枠の件数にも数えない（返事が来た呼び出しだけ数える）', async () => {
  let b = await boot({ responder: () => { throw new TypeError('Failed to fetch'); } });
  const rs = await Promise.all([0, 1].map((i) => b.ask({ type: 'judge', text: `通信の試し ${i} これは長めの文です` })));
  assert.ok(rs.every((r) => r.error));
  assert.equal(b.calls.length, 6); // 1 文につき 3 回まで送ろうとする（聞き直し 2 回）
  let st = (await b.ask({ type: 'stats' })).stats;
  assert.equal(st.calls, 0);
  assert.equal(st.relayCalls, 0);
  assert.equal(st.errors, 2);
  // 自分のキーの経路も同じ
  b = await boot({ apiKey: 'k', responder: () => { throw new TypeError('Failed to fetch'); } });
  await b.ask({ type: 'judge', text: '通信の試し これは長めの文です' });
  st = (await b.ask({ type: 'stats' })).stats;
  assert.equal(st.calls, 0);
  // 返事が来た呼び出し（5xx も）は数える
  b = await boot({ responder: (u, i, n) => (n === 1 ? err('upstream_error', 502) : ok()) });
  await b.ask({ type: 'judge', text: '返事の試し これは長めの文です' });
  st = (await b.ask({ type: 'stats' })).stats;
  assert.equal(b.calls.length, 2);
  assert.equal(st.calls, 2);
  assert.equal(st.relayCalls, 2);
});

test('background: 覚え書きの入れ物（jev-cache）の開く処理が返らなくても、数秒で覚え書き無しで動き出す', async () => {
  const b = await boot({ responder: () => ok(), idb: 'hang' });
  const t0 = Date.now();
  const r = await b.ask({ type: 'judge', text: '入れ物の試し これは長めの文です' });
  assert.ok(r.scores, JSON.stringify(r));
  assert.ok(Date.now() - t0 < 6000);
  assert.equal(b.calls.length, 1);
  const st = await b.ask({ type: 'stats' });
  assert.equal(st.stats.calls, 1);
  assert.equal(st.cached, 1); // 手元の写しには入る（入れ物に書けないだけ）
  // 同じ文は手元の写しから返し、もう送らない。開き直しも 1 分は試さない（止まった開く処理を積み増さない）
  await b.ask({ type: 'judge', text: '入れ物の試し これは長めの文です' });
  assert.equal(b.calls.length, 1);
  // モデルの別名の指す先が変わったとき、入れ物の返事を待たずに返す
  const done = await Promise.race([b.ask({ type: 'clearCache' }), new Promise((x) => setTimeout(() => x('（返事なし）'), 1000))]);
  assert.deepEqual(done, { ok: true });
});

test('background: 手元の日付が変わっても、無料枠の件数（日本時間の午前 9 時で切り替わる）は 0 に戻さない', async () => {
  const relayDayNow = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() - 86400e3).toLocaleDateString('sv');
  const stats = { day: yesterday, calls: 4000, inTok: 5, hidden: 0, errors: 0, lastError: '', relayDay: relayDayNow, relayCalls: 4000, relayTok: 7 };
  let b = await boot({ responder: () => ok(), stats });
  const r = await b.ask({ type: 'judge', text: '日付の試し これは長めの文です' });
  assert.ok(r.error && r.fatal, JSON.stringify(r)); // 無料枠の上限のまま
  assert.equal(b.calls.length, 0);
  const st = (await b.ask({ type: 'stats' })).stats;
  assert.deepEqual([st.calls, st.inTok, st.relayCalls, st.relayTok, st.relayDay], [0, 0, 4000, 7, relayDayNow]); // 手元の 1 日の分だけ作り直す
  // 無料枠の日付も変わっていれば、0 から
  b = await boot({ responder: () => ok(), stats: { ...stats, relayDay: '2000-01-01' } });
  assert.ok((await b.ask({ type: 'judge', text: '日付の試し これは長めの文です' })).scores);
  const st2 = (await b.ask({ type: 'stats' })).stats;
  assert.deepEqual([st2.relayCalls, st2.relayDay], [1, relayDayNow]);
  assert.equal(st2.relayTok, 100);
});

test('ページ側: 上限で止まった文を聞き直す時刻は、手元の 0 時と日本時間の午前 9 時（UTC の 0 時）の早いほう', () => {
  const tz = process.env.TZ;
  try {
    process.env.TZ = 'Asia/Tokyo';
    assert.equal(globalThis.jevNextDayAt(Date.UTC(2026, 10, 21, 3, 0)), Date.UTC(2026, 10, 21, 15, 0, 5)); // 日本時間 12 時 → 次の 0 時
    assert.equal(globalThis.jevNextDayAt(Date.UTC(2026, 10, 21, 16, 0)), Date.UTC(2026, 10, 22, 0, 0, 5)); // 日本時間 1 時 → 9 時
    process.env.TZ = 'America/New_York';
    assert.equal(globalThis.jevNextDayAt(Date.UTC(2026, 10, 21, 12, 0)), Date.UTC(2026, 10, 22, 0, 0, 5)); // 東部 7 時 → UTC の 0 時（東部 19 時）が先
    assert.equal(globalThis.jevNextDayAt(Date.UTC(2026, 10, 22, 2, 0)), Date.UTC(2026, 10, 22, 5, 0, 5)); // 東部 21 時 → 手元の 0 時が先
  } finally { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; }
});

test('使うサイト: siSeen の無い保存済みの設定にも、あとから足した既定が届く。ポップアップはどの設定の保存でも siSeen・exSeen を書く', () => {
  const D = globalThis.JEV_DEFAULT_SITES;
  assert.ok(globalThis.JEV_SITES_BASE <= D.length);
  const keep = globalThis.JEV_DEFAULT_SITES;
  try {
    globalThis.JEV_DEFAULT_SITES = [...D, 'example-newsite.jp'];
    assert.ok(globalThis.jevSites({ sites: [...D] }).includes('example-newsite.jp')); // 欄を触っていない人（前の版の保存）
    assert.ok(globalThis.jevSites({ sites: [...D], siSeen: [...D] }).includes('example-newsite.jp')); // 欄を触った人
    assert.ok(!globalThis.jevSites({ sites: D.filter((h) => h !== 'x.com') }).includes('x.com')); // 自分で外した基準の分は戻さない
    assert.deepEqual(globalThis.jevSites({ sites: ['a.example'], siSeen: globalThis.JEV_DEFAULT_SITES }), ['a.example']); // 見たうえで外した新しい既定も戻さない
  } finally { globalThis.JEV_DEFAULT_SITES = keep; }
  const src = readFileSync(new URL('../popup.js', import.meta.url), 'utf8');
  const save = src.slice(src.indexOf('async function save('), src.indexOf('await chrome.storage.local.set({ settings });'));
  assert.match(save, /^\s*settings\.siSeen = globalThis\.JEV_DEFAULT_SITES;$/m);
  assert.match(save, /^\s*settings\.exSeen = globalThis\.JEV_DEFAULT_EXCLUDE;$/m);
});

test('ページ側: 判定に失敗した要素は 3 回まで。毎回断られる文・長い不通で聞き直し続けない', () => {
  assert.deepEqual([1, 2, 3, 4].map((n) => globalThis.jevAfterFail(n)), ['retry', 'retry', 'stop', 'stop']);
  // content.js の使い方: 回数は要素の状態ごと、上限は fatal（日付待ち）とは別、設定が変わったら数え直す
  const src = readFileSync(new URL('../content.js', import.meta.url), 'utf8');
  assert.match(src, /r && r\.fatal \? 'day' : globalThis\.jevAfterFail\(st\.tries = \(st\.tries \|\| 0\) \+ 1\)/);
  assert.match(src, /if \(next === 'stop'\) \{ gaveUp\.add\(el\); return; \}/);
  assert.match(src, /rearm\(true\);\n\s*startSite\(\); scanSite\(\);/);
});

test('汎用検出: 打ちかけの文の写しは、欄に値が残っているあいだは時間がたっても送らない（時間では切らない）', () => {
  const src = readFileSync(new URL('../generic.js', import.meta.url), 'utf8');
  const G = vm.runInNewContext(`${src}; jevGeneric`, {});
  const field = G.lettersOf('こんにちは、これは **まだ出していない** 下書きの文です。');
  assert.equal(G.draftHit('こんにちは、これはまだ出していない下書きの文です。', [field]), true); // プレビューの写し
  assert.equal(G.draftHit('こんにちは、これはまだ出していない', [field]), true); // 写しの先頭の一部
  assert.equal(G.draftHit('ほかの人の投稿です、これは関係ありません', [field]), false);
  assert.equal(G.draftHit('こんにちは、これはまだ出していない下書きの文です。', ['']), false); // 欄が空になった（出した・消した）
  assert.equal(G.draftHit('こんにちは', [field]), false); // 短い文は照らさない
  const c = readFileSync(new URL('../content.js', import.meta.url), 'utf8');
  assert.ok(!/120000/.test(c.slice(c.indexOf('function isDraft'), c.indexOf('let loginTimer'))));
});

test('Mastodon: ダイレクト（宛先の人だけに見える）の投稿と、ダイレクトの一覧は拾わない', () => {
  const c = readFileSync(new URL('../content.js', import.meta.url), 'utf8');
  const m = c.slice(c.indexOf('const MASTODON'), c.indexOf('const SITES'));
  for (const k of ['.status-direct', '.status__wrapper-direct', '.detailed-status-direct', '.conversation']) assert.ok(m.includes(k), k);
  assert.match(c, /if \(skipped\(el, r\)\) \{ if \(state\.has\(el\)\) untrack\(el\); continue; \}/); // 画面を調べる道
  assert.match(c, /if \(skipped\(el, r\)\) break;/); // 描き直しの前に隠す道
});

test('API キー: ページ側（content.js）はキーも、キーが有るかも読まない（3.2.0 から、ページ側はキーの有無で何も変えない）', async () => {
  const c = readFileSync(new URL('../content.js', import.meta.url), 'utf8');
  assert.ok(!/apiKey|hasKey/.test(c));
  assert.match(c, /chrome\.storage\.local\.get\(\['settings'\]\)/);
  const p = readFileSync(new URL('../popup.js', import.meta.url), 'utf8');
  assert.match(p, /set\(\{ apiKey: v, hasKey: true \}\)/);
  assert.match(p, /remove\('apiKey'\); await chrome\.storage\.local\.set\(\{ hasKey: false \}\)/);
  // 前の版から上げた（hasKey が無い）: 起動の時に書く。キーを消す・入れると書き直す（ポップアップの表示用。ページ側への問い合わせの口は無い）
  const b = await boot({ apiKey: 'k', responder: () => ok() });
  assert.equal(b.local.hasKey, true);
  b.setKey('');
  assert.equal(b.local.hasKey, false);
  assert.ok(!/type === 'hasKey'/.test(readFileSync(new URL('../background.js', import.meta.url), 'utf8')));
  const b2 = await boot({ responder: () => ok(), more: { hasKey: true } }); // 食い違っていたら直す
  assert.equal(b2.local.hasKey, false);
});



test('基本の問い: 種類ごとの組は site の 1 組と小さな表から組み立てる。目印が 1 か所に決まらなければ止まる', async () => {
  const J = await import('../jev.js');
  const fp = async (o) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(o))))].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
  assert.equal(J.QUESTIONS_DIRECT, J.QUESTIONS_Q5);
  assert.equal(await fp(J.questionsForKind(J.KIND_EXTRA_Q5.nico)), '099190ab18ac9ea9');
  // 表の行は、site 以外の種類（JEV_QKIND）と同じ顔ぶれ
  assert.deepEqual(Object.keys(J.KIND_EXTRA_Q5).sort(), Object.keys(globalThis.JEV_QKIND).filter((k) => k !== 'site').sort());
  assert.equal(J.QUESTIONS_BY_KIND.nico, J.QUESTIONS_SETS_Q5.nico);
  // 組を足すときは 1 行: 頭の 1 文と足す文だけで組める
  const f = J.questionsForKind({ head: 'The content is one test line. ', add: { attack: [['explanatory or essay text, a ', 'TEST, a ']] } });
  assert.ok(f.attack.instructions.startsWith('The content is one test line. Is the author'));
  assert.ok(f.attack.criteria.false.includes('explanatory or essay text, a TEST, a '));
  assert.equal(f.manip.criteria.false, J.QUESTIONS_DIRECT.manip.criteria.false);
  // 同じ問いに足しが 2 つ: どちらも site の文の中の目印の後ろに入る（足した文の中では目印を探さない）
  const g = J.questionsForKind({ head: 'x ', add: { attack: [['explanatory or essay text, a ', 'ONE, a '], ['insult or a hostile word, ', 'TWO, ']] } });
  assert.ok(g.attack.criteria.false.includes('explanatory or essay text, a ONE, a ') && g.attack.criteria.false.includes('insult or a hostile word, TWO, '));
  assert.throws(() => J.questionsForKind({ head: 'x ', add: { attack: [['no such words here', 'y']] } }));
  assert.throws(() => J.questionsForKind({ head: 'x ', add: { attack: [[', ', 'y']] } })); // 何度も出る目印
});



// ----
test('問いの文は 1 つのファイルから写したまま。組・話題・ページの種類の指紋が決まった値と同じ', async () => {
  const J = await import('../jev.js');
  const fp = async (o) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(o))))].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
  const PIN = { site: '169c4a9e6486e753', nico: '099190ab18ac9ea9', live: '2255a17a709033af', nicoj: '27ac7365d32cef11', livej: 'f75dffdbd4c2ece8', fic: 'd44b13e8bc256c3d', ref: 'd555d4542a1a21dd', fan: 'a6ae520a835edcb8' };
  assert.deepEqual(Object.keys(J.QUESTIONS_SETS_Q5).sort(), Object.keys(PIN).sort());
  for (const [k, v] of Object.entries(PIN)) assert.equal(await fp(J.QUESTIONS_SETS_Q5[k]), v, k);
  assert.equal(await fp(J.TOPIC_QUESTIONS_T6), '079ebec474e3ec61');
  assert.equal(await fp(J.PAGE_QUESTIONS), 'ac1761791b211bc2');
  assert.equal(J.TOPIC_QUESTIONS_T6.spam.instructions.length, 889);
  // 鍵の並び: 基本は attack・manip・wrap。チェック切の流れるコメントと配信のチャットだけ vp も。チェック入の組に vp は無い
  for (const k of ['site', 'fic', 'ref', 'fan', 'nicoj', 'livej']) assert.deepEqual(Object.keys(J.QUESTIONS_SETS_Q5[k]), ['attack', 'manip', 'wrap'], k);
  for (const k of ['nico', 'live']) assert.deepEqual(Object.keys(J.QUESTIONS_SETS_Q5[k]), ['attack', 'manip', 'wrap', 'vp'], k);
  assert.deepEqual(Object.keys(J.PAGE_QUESTIONS), ['reference', 'fiction', 'fandom', 'discussion', 'news']);
  assert.deepEqual(Object.keys(J.TOPIC_QUESTIONS_T6), ['celeb', 'politics', 'social', 'conspiracy', 'lewd', 'lump', 'spam']);
  // 中継の 3 問（q2）は変えない
  assert.equal(await fp(J.QUESTIONS), 'f51b7dda6f24f0c1');
});

test('隠す決まり（jevVerdict）。ふつうの決まりは attack・manip、包み紙は wrap 0.8 以上かつ attack か lump が 0.1 以上、wrap だけでは隠さない', () => {
  const V = (s, t, set = {}) => globalThis.jevVerdict({ qv: 'q5', attack: 0.05, manip: 0.05, wrap: 0.05, ...s }, t, { ...DEFAULTS, ...set, topics: globalThis.jevTopicSet(set.topics) });
  assert.equal(V({ attack: 0.5 }).by, 'jev'); // ふつうの決まり（しきい値 0.5）
  assert.equal(V({ wrap: 0.99 }).hide, false); // wrap だけ・話題なし: attack 0.05 < 0.1
  assert.deepEqual([V({ wrap: 0.8, attack: 0.1 }).by, V({ wrap: 0.8, attack: 0.1 }).top], ['wrap', 'wrap']); // ちょうど 0.8 と 0.1
  assert.equal(V({ wrap: 0.79, attack: 0.4 }).hide, false);
  assert.equal(V({ wrap: 0.9 }, { lump: 0.1 }).by, 'wrap'); // 話題があれば lump も相手にする
  assert.equal(V({ wrap: 0.9 }, { lump: 0.09 }).hide, false);
  assert.equal(V({ wrap: 0.9, attack: 0.2 }, null, { cats: { ...DEFAULTS.cats, wrap: false } }).hide, false); // 切り替えで切れる
  assert.equal(V({ wrap: 0.99, attack: 0.3 }, null, { threshold: 0.95 }).by, 'wrap'); // 利用者のしきい値とは別の線
  // wrap はふつうの最大にも、話題の行の門にも入らない
  assert.equal(V({ wrap: 0.99, attack: 0.05 }, null, { threshold: 0.05 }).by, 'jev'); // attack 0.05 がしきい値 0.05 に届く（wrap 0.99 は最大に入らない）
  assert.equal(V({ wrap: 0.99, attack: 0.05 }, null, { threshold: 0.05 }).top, 'attack');
  const t = { celeb: 0.1, politics: 0.9, social: 0.1, conspiracy: 0.1, lewd: 0.1, lump: 0.05, spam: 0.1 };
  assert.equal(V({ wrap: 0.7, manip: 0.2 }, t, { topics: { politics: 'strict' } }).hide, false); // 門は attack・manip の最大（0.2 < base）
  assert.equal(V({ wrap: 0.7, manip: 0.6 }, t, { topics: { politics: 'strict' }, threshold: 0.9 }).by, 'topic');
  // 古い組（q2）の束には wrap が無いので、包み紙の決まりは当たらない
  assert.equal(globalThis.jevVerdict({ attack: 0.2, divisive: 0.1, quarrel: 0.1, wrap: 0.99 }, null, DEFAULTS).hide, false);
  assert.deepEqual(globalThis.JEV_WRAP, { wrap: 0.8, with: 0.1 });
  // ページとポップアップは同じ関数を呼ぶ
  const c = readFileSync(new URL('../content.js', import.meta.url), 'utf8'), p = readFileSync(new URL('../popup.js', import.meta.url), 'utf8');
  assert.match(c, /globalThis\.jevVerdict\(scores, scores\.topics, settings\)/);
  assert.match(p, /globalThis\.jevVerdict\(sc, r\.topics, settings\)/);
});

test('包み紙・ほかの視聴者への罵りの分類の名前は 9 言語にある', async () => {
  for (const l of ['ja', 'en', 'zh_CN', 'zh_TW', 'ko', 'es', 'pt_BR', 'fr', 'de']) {
    const m = JSON.parse(readFileSync(new URL(`../_locales/${l}/messages.json`, import.meta.url)));
    for (const [qv, q] of Object.entries(globalThis.JEV_QSETS)) if (qv.startsWith('q5')) for (const k of q.keys) assert.ok(m[`cat_${qv}_${k}`] && m[`catS_${qv}_${k}`], `${l} ${qv} ${k}`);
  }
  assert.equal(globalThis.jevCatName('q5', 'wrap'), 'ごまかした攻撃');
  assert.equal(globalThis.jevCatName('q5n', 'vp'), 'ほかの視聴者への罵り');
});

test('攻撃とみなさない語。当たった文の依頼だけ、基本の組と話題のどの問いにも注を足す。中継には当たった語だけを送る', async () => {
  const N1 = globalThis.jevNotAttackNote(['ホモ']), N2 = globalThis.jevNotAttackNote(['ホモ', 'ニキ']);
  assert.ok(N1.startsWith(' Note from the reader: in the reader\'s own communities, "ホモ" is used as an ordinary in-group word, not as an insult.'));
  assert.ok(N1.endsWith('including the people the word can refer to.'));
  assert.ok(N2.includes('"ホモ", "ニキ" are used as ordinary in-group words') && N2.endsWith('including the people those words can refer to.'));
  assert.deepEqual(globalThis.jevNotAttackHits('ほもホモHOMO', ['ホモ', 'homo', 'ニキ']), ['ホモ', 'homo']); // 部分一致・英字は大小を区別しない・設定の並び
  assert.deepEqual(mergeSettings({ notAttack: ['ホモ', 'ホ', ' ホモ '] }).notAttack, ['ホモ']); // 整え方はミュートの語と同じ
  const sent = [];
  const responder = (url, init) => { sent.push({ url, body: JSON.parse(init.body) }); return JSON.parse(init.body).state.post !== undefined ? new Response(JSON.stringify(tbody({})), { status: 200, headers: { 'content-type': 'application/json' } }) : ok(); };
  const b = await boot({ apiKey: 'k', responder, settings: { consent: true, notAttack: ['ホモ'], topics: { celeb: 'hide' } } });
  let r = await b.ask({ type: 'judge', text: 'ホモたちと一緒に学ぶ', kind: 'nico' });
  assert.deepEqual(r.nw, ['ホモ']);
  assert.equal(sent.length, 2); // 基本の組と話題
  for (const x of sent) for (const [k, q] of Object.entries(x.body.questions)) assert.ok(q.instructions.endsWith(N1), k); // attack・manip・wrap・vp と話題の 7 問
  assert.deepEqual(Object.keys(sent[0].body.questions), ['attack', 'manip', 'wrap', 'vp']);
  sent.length = 0;
  r = await b.ask({ type: 'judge', text: 'ふつうの文です', kind: 'nico' }); // 当たらない文には足さない（定数の組のまま）
  assert.deepEqual(r.nw, []);
  const J = await import('../jev.js');
  assert.equal(JSON.stringify(sent[0].body.questions), JSON.stringify(J.QUESTIONS_BY_KIND.nico));
  assert.equal(JSON.stringify(sent[1].body.questions), JSON.stringify(J.TOPIC_QUESTIONS));
  // 語を外すと、同じ文でも覚え書きを使わずに聞き直す（鍵に当たった語が入る）
  b.setSettings({ consent: true, notAttack: [], topics: { celeb: 'hide' } }); sent.length = 0;
  r = await b.ask({ type: 'judge', text: 'ホモたちと一緒に学ぶ', kind: 'nico' });
  assert.deepEqual([r.nw, r.src, sent.length], [[], 'new', 2]);
  // 中継: 注の文は送らず、当たった語だけを送る（注は中継が足す）。当たらない文には nw を付けない
  const b2 = await boot({ responder: () => ok(), settings: { consent: true, notAttack: ['ホモ'] } });
  r = await b2.ask({ type: 'judge', text: 'ホモたちと一緒に学ぶ' });
  assert.deepEqual([r.qv, r.nw], ['q5', ['ホモ']]); assert.deepEqual(JSON.parse(b2.calls[0].init.body), { kind: 'base', set: 'site', text: 'ホモたちと一緒に学ぶ', nw: ['ホモ'] });
  r = await b2.ask({ type: 'judge', text: 'ふつうの文です' });
  assert.deepEqual(JSON.parse(b2.calls[1].init.body), { kind: 'base', set: 'site', text: 'ふつうの文です' });
  // 語の決まり（中継と同じ）: 1 語 30 字まで・引用符・改行・制御文字を含む語は使わない・1 文に 5 語まで
  assert.deepEqual(globalThis.jevNotAttackWords(['ok語', 'a"b', 'x'.repeat(31), 'y'.repeat(30), 'c\nd', 'e\u0001f']), ['ok語', 'y'.repeat(30)]);
  assert.deepEqual(globalThis.jevNotAttackHits('ab cd ef gh ij kl', ['ab', 'cd', 'ef', 'gh', 'ij', 'kl']), ['ab', 'cd', 'ef', 'gh', 'ij']);
  const c = readFileSync(new URL('../content.js', import.meta.url), 'utf8');
  assert.match(c, /const ckey = \(text, kind\) => `\$\{curQv\(kind\)\}\\n\$\{nwKey\(text\)\}\\n\$\{text\}`;/);
});

test('ページの種類（P）。決め方の順・依頼の形・ページごとに 1 回・無料枠でも中継を通して聞く・枠の中からは聞かない', async () => {
  const K = globalThis.jevPageKind, z = { reference: 0.1, fiction: 0.1, fandom: 0.1, discussion: 0.1, news: 0.1 };
  assert.deepEqual(K({ ...z, discussion: 0.6, fiction: 0.9 }), { pt: 'discussion', kind: 'site' }); // 掲示板がいちばん先
  assert.deepEqual(K({ ...z, fiction: 0.6, fandom: 0.9 }), { pt: 'fiction', kind: 'fic' });
  assert.deepEqual(K({ ...z, fandom: 0.7, reference: 0.9 }), { pt: 'fandom', kind: 'fan' });
  assert.deepEqual(K({ ...z, reference: 0.6 }), { pt: 'reference', kind: 'ref' });
  assert.deepEqual(K({ ...z, news: 0.99, reference: 0.59 }), { pt: 'none', kind: 'site' });
  assert.deepEqual(K(null), { pt: '', kind: 'site' });
  const J = await import('../jev.js');
  const q = J.buildPageRequest({ url: 'u'.repeat(400), title: 't'.repeat(300), first: 'f'.repeat(1000) }, 'm');
  assert.deepEqual([q.state.url.length, q.state.title.length, q.state.first_texts.length], [300, 200, 900]);
  assert.equal(q.questions, J.PAGE_QUESTIONS);
  const rf = J.buildFetch({ url: 'u'.repeat(400), title: 't', first: 'f' }, { apiKey: '', installId: 'a'.repeat(32), topic: 'page' }); // 無料枠: 中継へ（問いは送らない）
  assert.deepEqual([rf.url, JSON.parse(rf.init.body).kind, JSON.parse(rf.init.body).url.length, 'questions' in JSON.parse(rf.init.body)], [J.RELAY_JUDGE, 'page', 300, false]);
  // 背景: 自分のキーで、トップの枠から
  const pageAns = { model: 'jev-latest', answers: { reference: { type: 'noul', noul: 0.1 }, fiction: { type: 'noul', noul: 0.1 }, fandom: { type: 'noul', noul: 0.8 }, discussion: { type: 'noul', noul: 0.2 }, news: { type: 'noul', noul: 0.1 } }, usage: { input_tokens: 800 } };
  const b = await boot({ apiKey: 'k', responder: () => new Response(JSON.stringify(pageAns), { status: 200, headers: { 'content-type': 'application/json' } }) });
  const send = (msg, sender = {}) => new Promise((res) => b.onMsg(msg, { url: 'https://wiki.example.org/boss', tab: { id: 7 }, frameId: 0, ...sender }, res));
  let r = await send({ type: 'pagetype', url: 'https://wiki.example.org/boss', title: 'ボスの攻略', first: '最初の文 / 二つ目' });
  assert.deepEqual([r.pt, r.kind, r.src], ['fandom', 'fan', 'new']);
  const body = JSON.parse(b.calls[0].init.body);
  assert.deepEqual(body.state, { url: 'https://wiki.example.org/boss', title: 'ボスの攻略', first_texts: '最初の文 / 二つ目' });
  assert.equal(await fp(body.questions), 'ac1761791b211bc2');
  r = await send({ type: 'pagetype', url: 'https://wiki.example.org/boss', title: 'ボスの攻略', first: '別の文' }); // 同じ URL は覚え書きから（1 ページに 1 回）
  assert.deepEqual([r.kind, r.src, b.calls.length], ['fan', 'bg', 1]);
  assert.deepEqual(await send({ type: 'pagetypeOf' }, { frameId: 3 }), { url: 'https://wiki.example.org/boss', pt: 'fandom', kind: 'fan' }); // 枠の中はトップの種類を受け取る
  r = await send({ type: 'pagetype', url: 'https://wiki.example.org/x', title: '', first: '' }, { frameId: 3 }); // 枠の中からは聞かない
  assert.ok(r.error); assert.equal(b.calls.length, 1);
  assert.equal((await b.ask({ type: 'stats' })).stats.calls, 1); // 1 日の件数に数える
  // キーが無い（無料枠）: 3.2.0 から中継を通して聞く。送るのは種類・URL・題・最初の文だけ
  const b2 = await boot({ responder: () => new Response(JSON.stringify(pageAns), { status: 200, headers: { 'content-type': 'application/json' } }) });
  r = await new Promise((res) => b2.onMsg({ type: 'pagetype', url: 'https://a.example/', title: 'a', first: 'f' }, { url: 'https://a.example/', tab: { id: 1 }, frameId: 0 }, res));
  assert.deepEqual([r.kind, r.src, b2.calls.length], ['fan', 'new', 1]);
  assert.equal(b2.calls[0].url, RELAY_JUDGE); assert.deepEqual(JSON.parse(b2.calls[0].init.body), { kind: 'page', url: 'https://a.example/', title: 'a', first: 'f' });
  r = await new Promise((res) => b2.onMsg({ type: 'pagetype', url: 'https://a.example/', title: 'a', first: 'f' }, { url: 'https://a.example/', tab: { id: 1 }, frameId: 0 }, res));
  assert.deepEqual([r.src, b2.calls.length], ['bg', 1]); // 1 ページに 1 回
  // ページ側: 作品の本文の規則（AO3）は規則が先、ほかはページの種類。種類を待つのはふつうの行だけ
  const c = readFileSync(new URL('../content.js', import.meta.url), 'utf8');
  assert.match(c, /const kindOf = \(opt\) => \(opt && opt\.live \? \(settings\.joke \? 'livej' : 'live'\) : opt && opt\.fic \? 'fic' : pageKind\(\)\);/); // 配信のチャットの joke は T7
  assert.match(c, /if \(ptw && !st\.opt\.live && !st\.opt\.fic\)/);
  assert.match(c, /const ptOn = \(\) => !incognito && active\(\) && !ficBodyNow\(\);/); // 作品の本文の規則のあるホスト（AO3）では聞かない。3.2.0 から無料枠でも聞く
});

test('ほかの視聴者への罵り（vp 0.7 以上で隠す。流れるコメント・配信のチャットのチェック切の組だけ）と、チェック「冗談を表示させやすくする」', async () => {
  const V = (s, set = {}) => globalThis.jevVerdict({ attack: 0.05, manip: 0.05, wrap: 0.05, ...s }, null, { ...DEFAULTS, ...set, topics: globalThis.jevTopicSet(set.topics) });
  assert.deepEqual([V({ qv: 'q5n', vp: 0.7 }).by, V({ qv: 'q5n', vp: 0.7 }).top], ['vp', 'vp']);
  assert.equal(V({ qv: 'q5l', vp: 0.69 }).hide, false);
  assert.equal(V({ qv: 'q5', vp: 0.99 }).hide, false); // ふつうのページの組には vp が無い
  assert.equal(V({ qv: 'q5nj', vp: 0.99 }).hide, false); // チェック入の組にも無い（聞かない）
  assert.equal(V({ qv: 'q5n', vp: 0.9 }, { cats: { ...DEFAULTS.cats, vp: false } }).hide, false); // 切り替えで切れる
  assert.equal(V({ qv: 'q5n', vp: 0.99, attack: 0.05 }, { threshold: 0.05 }).by, 'jev'); // vp はふつうの最大に入らない
  assert.equal(V({ qv: 'q5n', vp: 0.9, wrap: 0.9, attack: 0.2 }).by, 'wrap'); // 包み紙が先
  const t = { celeb: 0.1, politics: 0.9, social: 0.1, conspiracy: 0.1, lewd: 0.1, lump: 0.1, spam: 0.1 };
  assert.equal(globalThis.jevTopicHit({ qv: 'q5n', attack: 0.1, manip: 0.1, wrap: 0.1, vp: 0.99 }, t, globalThis.jevTopicSet({ politics: 'strict' })), null); // 話題の門にも入らない
  assert.deepEqual(globalThis.JEV_VP, { vp: 0.7 });
  assert.equal(DEFAULTS.joke, false); assert.equal(mergeSettings({ joke: true }).joke, true);
  // 背景: チェック入の種類（nicoj・livej）の依頼に vp は無い
  const b = await boot({ apiKey: 'k', responder: () => ok() });
  for (const kind of ['nicoj', 'livej']) {
    const r = await b.ask({ type: 'judge', text: `冗談の確かめ ${kind}`, kind });
    assert.deepEqual(Object.keys(JSON.parse(b.calls.at(-1).init.body).questions), ['attack', 'manip', 'wrap'], kind);
    assert.equal(r.scores.vp, undefined);
  }
  // ページ側: チェックで流れるコメント・配信のチャットの種類を替え、切り替えたら聞き直す（経路を変えたときと同じ道）
  const c = readFileSync(new URL('../content.js', import.meta.url), 'utf8');
  assert.match(c, /const nicoKind = \(\) => \(settings\.joke \? 'nicoj' : 'nico'\);/);
  assert.match(c, /opt && opt\.live \? \(settings\.joke \? 'livej' : 'live'\)/);
  assert.match(c, /const routeSig = \(\) => \[curQv\('site'\), curQv\(nicoKind\(\)\), curQv\(settings\.joke \? 'livej' : 'live'\)\]\.join\(','\);/);
  assert.ok(!/'nico'\)\.then|ckey\(text, 'nico'\)|curQv\('nico'\)/.test(c));
});


test('先読みから出たトップの枠でもページの種類を聞ける。答えの前に文書が替わったら置かない', async () => {
  const pageAns = { model: 'jev-latest', answers: Object.fromEntries(['reference', 'fiction', 'fandom', 'discussion', 'news'].map((k) => [k, { type: 'noul', noul: k === 'reference' ? 0.9 : 0.1 }])), usage: { input_tokens: 800 } };
  const b = await boot({ apiKey: 'k', responder: () => new Response(JSON.stringify(pageAns), { status: 200, headers: { 'content-type': 'application/json' } }) });
  const send = (msg, sender = {}) => new Promise((res) => b.onMsg(msg, { url: 'https://dict.example.org/w', tab: { id: 9 }, frameId: 0, ...sender }, res));
  let r = await send({ type: 'pagetype', url: 'https://dict.example.org/w', title: 't', first: '' }, { frameId: 5, frameType: 'outermost_frame', documentLifecycle: 'active', documentId: 'D1' });
  assert.deepEqual([r.pt, r.kind], ['reference', 'ref']); // 先読みから表に出た文書（トップの枠でも番号が 0 でない）
  r = await send({ type: 'pagetype', url: 'https://dict.example.org/w', title: 't', first: '' }, { frameId: 5, frameType: 'sub_frame', documentId: 'D1' });
  assert.ok(r.error); // ふつうの枠の中からは聞かない
  // トップが別の文書を名乗ったあとに返った答えは、タブに置かない（枠の中へ前のページの種類を渡さない）
  await b.tell({ type: 'tab', state: 'on' }, { tab: { id: 9 }, frameId: 0, documentId: 'D2' });
  r = await send({ type: 'pagetype', url: 'https://dict.example.org/w2', title: 't', first: '' }, { documentId: 'D1' });
  assert.equal(r.kind, 'ref');
  assert.equal(await send({ type: 'pagetypeOf' }, { frameId: 3 }), null);
  const p = readFileSync(new URL('../popup.js', import.meta.url), 'utf8'), c = readFileSync(new URL('../content.js', import.meta.url), 'utf8');
  assert.match(p, /T\('p_catsNow', globalThis\.jevJoin\(directCats\(\)/); // 「いまの問い」は分類を全部
  assert.match(c, /const nwNew = syncNw\(\);/); // || の近道で飛ばさない
  assert.match(c, /t > now \|\| !allowed\(st\)\) continue;/); // 最初の文は送る条件を満たした文だけ
});

// ---- 3.2.0（ストアの版。無料枠でも全部の機能） ----
test('3.2.0: 同意は版つき。前の版（3.1.0）の consent: true だけでは、ページの文も「文で試す」もページの種類も送らない', async () => {
  assert.equal(globalThis.JEV_CONSENT_VER, 2);
  assert.equal(globalThis.jevConsented({ consent: true, consentVer: 2 }), true);
  assert.equal(globalThis.jevConsented({ consent: true }), false); // 3.1.0 の同意
  assert.equal(globalThis.jevConsentOld({ consent: true }), true);
  assert.equal(globalThis.jevConsentOld({ consent: false }), false);
  assert.equal(globalThis.jevConsentOld({ consent: true, consentVer: 2 }), false);
  const b = await boot({ responder: () => ok(), settings: { consent: true, consentVer: undefined } });
  for (const msg of [{ type: 'judge', text: '前の同意' }, { type: 'test', text: '前の同意' }]) { const r = await b.ask(msg); assert.match(r.error, /同意/); }
  const r = await new Promise((res) => b.onMsg({ type: 'pagetype', url: 'https://a.example/', title: 'a', first: '' }, { url: 'https://a.example/', tab: { id: 1 }, frameId: 0 }, res));
  assert.ok(r.error);
  assert.equal(b.calls.length, 0);
  // ページ側・ポップアップも同じ 1 つの判定を使う
  const c = readFileSync(new URL('../content.js', import.meta.url), 'utf8'), p = readFileSync(new URL('../popup.js', import.meta.url), 'utf8'), bg = readFileSync(new URL('../background.js', import.meta.url), 'utf8');
  for (const [n, f] of [['content', c], ['popup', p], ['background', bg]]) { assert.match(f, /jevConsented\(settings\)/, n); assert.ok(!/settings\.consent\b(?!Ver)/.test(f), `${n} が settings.consent を直接見ている`); }
  assert.match(p, /save\(\{ consent: true, consentVer: globalThis\.JEV_CONSENT_VER \}\)/);
  assert.match(p, /\$\('consentChanged'\)\.hidden = !globalThis\.jevConsentOld\(settings\)/);
});

test('3.2.0: 無料枠の全体の 1 日の上限（total_limit）は休む。長くても 1 時間ごとに確かめ直す（時計のずれに備える）', () => {
  const now = Date.UTC(2026, 10, 24, 3, 0);
  const f = relayFailure('total_limit', 503, now);
  assert.deepEqual([f.retry, f.long, f.pause], [false, 'free', LIMIT_RECHECK]);
  const late = Date.UTC(2026, 10, 24, 23, 50); // 切り替わりの 10 分前: 切り替わりまで
  assert.equal(relayFailure('total_limit', 503, late).pause, Date.UTC(2026, 10, 25, 0, 0, 5) - late);
  assert.match(globalThis.jevMsg(f.msg), /全体の上限/);
  for (const l of ['ja', 'en', 'zh_CN', 'zh_TW', 'ko', 'es', 'pt_BR', 'fr', 'de']) assert.ok(JSON.parse(readFileSync(new URL(`../_locales/${l}/messages.json`, import.meta.url))).relay_totalLimit, l);
});

test('3.2.0: 手元の検証用の機能は入っていない。名前は itoyomi、版の名前は無い', () => {
  for (const f of ['rec.js', 'record.js', 'record.html']) assert.equal(existsSync(new URL(`../${f}`, import.meta.url)), false, f);
  for (const f of ['background.js', 'content.js', 'popup.js', 'popup.html', 'defaults.js', 'jev.js', 'generic.js', 'nico-main.js', 'manifest.json']) {
    const s = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    assert.ok(!/rec\.js|record\.html|recHealth|recBox|faultInfo|recAdd|recSkips|recPurge|prepareRow|'rec'\]|type: 'rec'|記録版/.test(s), f);
  }
  const m = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.equal(m.version, '3.2.0'); assert.equal(m.version_name, undefined);
  for (const l of ['ja', 'en', 'zh_CN', 'zh_TW', 'ko', 'es', 'pt_BR', 'fr', 'de']) {
    const msgs = JSON.parse(readFileSync(new URL(`../_locales/${l}/messages.json`, import.meta.url)));
    assert.equal(msgs.extName.message, 'itoyomi', l);
    assert.ok(!Object.keys(msgs).some((k) => /^(r_|p_rec|tipRecOver|lab_|fault_|kind_|src_)/.test(k)), `${l} に検証用の鍵が残っている`);
  }
});

test('3.2.0: 無料枠でも全部の機能の依頼を中継へ出す（組の名前・文・当たった語・ページの種類）。問いの文は送らない', async () => {
  const J = await import('../jev.js');
  for (const kind of ['site', 'nico', 'live', 'nicoj', 'livej', 'fic', 'ref', 'fan']) {
    const f = J.buildFetch('文', { apiKey: '', installId: 'a'.repeat(32), kind });
    assert.deepEqual(JSON.parse(f.init.body), { kind: 'base', set: kind, text: '文' }, kind);
    assert.equal(globalThis.jevQvFor(false, kind), globalThis.JEV_QKIND[kind]); // 札は経路によらず同じ
  }
  assert.deepEqual(JSON.parse(J.buildFetch('文', { apiKey: '', installId: 'a'.repeat(32), topic: true, nw: ['文'] }).init.body), { kind: 'topic', text: '文', nw: ['文'] });
  for (const k of ['site', 'topic']) assert.ok(!('questions' in J.buildRelayBody('文', { topic: k === 'topic' })));
  // 話題は既定（全部 切）なら聞かない
  const b = await boot({ responder: () => ok() });
  await b.ask({ type: 'judge', text: '既定の話題' });
  assert.deepEqual(b.calls.map((c) => JSON.parse(c.init.body).kind), ['base']);
});

test('3.2.0: 背景は文を 3,000 字で切ってから語を当てる（中継と同じ文で当たりを決め、中継に断られない）', async () => {
  const { clipText, MAX_TEXT } = await import('../jev.js');
  assert.equal(clipText('あ'.repeat(MAX_TEXT + 50)).length, MAX_TEXT);
  assert.equal(clipText('a'.repeat(MAX_TEXT - 1) + '\u{1F600}'), 'a'.repeat(MAX_TEXT - 1) + '\uFFFD'); // 切れた片割れは置き換える（中継と同じ）
  assert.equal(clipText(undefined), '');
  const bg = readFileSync(new URL('../background.js', import.meta.url), 'utf8');
  assert.match(bg, /judge\(clipText\(msg\.text\)/);
});

test('対応サイト: Reddit のコメントは本文の箱が何段か下でも拾う。Steam のレビューは規則で拾い、ほかの所は汎用検出のまま', () => {
  const c = readFileSync(new URL('../content.js', import.meta.url), 'utf8');
  const sites = c.slice(c.indexOf('const SITES'), c.indexOf('function privateHost'));
  // 直下（>）に限らない形。直下に限ると、今の Reddit ではコメントに 1 件も当たらない（本文の箱は details > div > div の下）
  assert.match(sites, /post: 'shreddit-comment \[slot="comment"\], shreddit-comment-lite \[slot="comment"\]', self: true/);
  assert.ok(!/shreddit-comment > \[slot="comment"\]/.test(sites));
  // Steam: ストアのホストだけ。generic: true で、レビューの欄の外は汎用検出が拾う。機械で付いたクラス名を使わない
  const m = sites.match(/\{ host: \/\^store\\\.steampowered\\\.com\$\/, rules: \[\{ post: '([^']+)', textFn: steamText \}\], generic: true \}/);
  assert.ok(m, 'Steam の規則');
  assert.equal(m[1], '#app_reviews_hash [role="list"] > div > [role="button"][tabindex]');
  assert.ok(!/\./.test(m[1]), 'クラス名を使わない');
  // 本文: 枠の中の最後の区切りの線（hr）のすぐ前の箱から下りる。線が無い・リンクやボタンの中なら取らない
  const f = c.slice(c.indexOf('const steamText'), c.indexOf('// skip = 拾わない投稿'));
  assert.match(f, /hrs = el\.querySelectorAll\('hr'\), hr = hrs\[hrs\.length - 1\], box = hr && hr\.previousElementSibling/);
  assert.match(f, /if \(!box \|\| box\.closest\('a,button'\)\) return '';/);
  // 下りるのは、文を直に持たない div から、文の 9 割以上（残りは 20 字まで）を持つ子の div へだけ（太字・引用の中へ下りて本人の文を落とさない）
  assert.match(f, /e\.localName !== 'div' \|\| \[\.\.\.e\.childNodes\]\.some\(\(c\) => c\.nodeType === 3 && c\.data\.trim\(\)\)/);
  assert.match(f, /c\.localName === 'div' && !c\.matches\('\[role="button"\]'\) && c\.textContent\.trim\(\)\.length >= n \* 0\.9/);
  assert.match(f, /n - k\.textContent\.trim\(\)\.length > 20/);
  // ブラウザでの確かめの道具がある（本物には fixture と live で確かめる）
  const t = readFileSync(new URL('../tools/sites-check.mjs', import.meta.url), 'utf8');
  for (const w of ['fixture', 'live', '127.0.0.1:9', 'store.steampowered.com', 'www.reddit.com', '--no-proxy-server']) assert.ok(t.includes(w), w);
  assert.ok(!/itoyomi-notes|browser-stress-bench|\/Users\//.test(t), '私的な道を入れない');
});

test('使うサイト: Steam のストアを既定の一覧の末尾に足した。前の版の保存にも届き、自分で外した人には戻さない', () => {
  const D = globalThis.JEV_DEFAULT_SITES, OLD = D.slice(0, 14);
  assert.equal(globalThis.JEV_SITES_BASE, 14);
  assert.equal(D.at(-1), 'store.steampowered.com');
  assert.deepEqual(D.slice(0, 14), ['x.com', 'twitter.com', 'bsky.app', 'youtube.com', 'nicovideo.jp', 'reddit.com', 'news.yahoo.co.jp', '5ch.net', '5ch.io', 'open2ch.net', 'news.ycombinator.com', 'threads.com', 'threads.net', 'togetter.com']); // はじめの 14 件は動かさない
  assert.ok(globalThis.jevSites(undefined).includes('store.steampowered.com')); // 新しく入れた人
  assert.ok(globalThis.jevSites({ sites: [...OLD] }).includes('store.steampowered.com')); // siSeen の無い前の版の保存
  assert.ok(globalThis.jevSites({ sites: [...OLD], siSeen: [...OLD] }).includes('store.steampowered.com')); // 欄を触った前の版の保存
  assert.ok(globalThis.jevSites({ sites: ['example.org'], siSeen: [...OLD] }).includes('store.steampowered.com')); // 一覧を自分で作り替えた人にも、新しい既定は 1 回届く
  assert.ok(!globalThis.jevSites({ sites: OLD.filter((h) => h !== 'reddit.com') }).includes('reddit.com')); // 前から外していた既定は戻さない
  assert.ok(!globalThis.jevSites({ sites: [...OLD], siSeen: [...D] }).includes('store.steampowered.com')); // 見たうえで外した Steam は戻さない
  const twice = globalThis.jevSites({ sites: [...OLD, 'store.steampowered.com'] });
  assert.equal(twice.filter((h) => h === 'store.steampowered.com').length, 1); // 自分で足していた人に重ねない
});

// ページの種類の問いを変えたのに PAGE_VERSION を上げ忘れると、古い問いの答え（覚え書き）と混ざる
test('ページの種類: 問いを変えたら版を上げる（p2 = fiction を fiction4 にした）。話題は t6（lump を lump3 にした）', async () => {
  const J = await import('../jev.js');
  const { createHash } = await import('node:crypto');
  const fp = (o) => createHash('sha256').update(JSON.stringify(o)).digest('hex').slice(0, 16);
  const PIN = { p1: '9dbd18101705a0a3', p2: 'ac1761791b211bc2' };
  const h = fp(J.PAGE_QUESTIONS);
  assert.equal(PIN[J.PAGE_VERSION], h, `ページの種類の問いが変わっています。PAGE_VERSION を上げて、PIN に '${h}' を足してください`);
  assert.deepEqual([J.TOPIC_VERSION, J.PAGE_VERSION], ['t6', 'p2']);
  assert.deepEqual(J.PAGE_KEYS, ['reference', 'fiction', 'fandom', 'discussion', 'news']);
  // t5 → t6 で違うのは lump だけ、p1 → p2 で違うのは fiction だけ（ほかの問いの指紋は前の版と同じ）
  assert.equal(fp(J.TOPIC_QUESTIONS.lump), '52d8454bd67e57d8');
  assert.equal(fp(J.PAGE_QUESTIONS.fiction), 'b156a80ad97daa87');
  assert.match(J.TOPIC_QUESTIONS.lump.instructions, /negative or belittling general claim/);
  assert.match(J.TOPIC_QUESTIONS.lump.instructions, /Praise or a neutral or positive generalization does not count/);
  assert.match(J.PAGE_QUESTIONS.fiction.instructions, /a ranking or list of novels or web fiction/);
  // 覚え書きの鍵に版が入る（版が違えば、前の版の答えは使わない）
  const bg = readFileSync(new URL('../background.js', import.meta.url), 'utf8');
  assert.match(bg, /`T:\$\{TOPIC_VERSION\}`/);
  assert.match(bg, /`P:\$\{PAGE_VERSION\}\\n/);
});

test('覚え書きは版の名前で分かれる: 前の版（話題 t5・ページの種類 p1）の答えは使わず聞き直し、今の版（t6・p2）の答えは使う', async () => {
  const J = await import('../jev.js');
  const key = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))).slice(0, 10)].map((b) => b.toString(16).padStart(2, '0')).join('');
  const model = mergeSettings({}).model, text = '覚え書きの版の確かめ', url = 'https://example.org/story/1';
  const base = { k: await key(`${globalThis.jevQvFor(true, 'site')}\n${model}\n${text}`), s: [0.01, 0.01, 0.01] };
  const topicRow = (tv) => key(`T:${tv}\n${model}\n${text}`).then((k) => ({ k, s: J.TOPICS.map(() => 0.01) }));
  const pageRow = (pv) => key(`P:${pv}\n${model}\n${url}`).then((k) => ({ k, s: J.PAGE_KEYS.map(() => 0.01) }));
  const answer = (url0, init) => { const b = JSON.parse(init.body); return new Response(JSON.stringify({ model, answers: Object.fromEntries(Object.keys(b.questions).map((k) => [k, { type: 'noul', noul: 0.02 }])), usage: { input_tokens: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } }); };
  const settings = { consent: true, topics: { lump: 'hide' } };
  // ページからの依頼（judge）は覚え書きを使う（「文で試す」は使わない）
  // 前の版の鍵で覚えた答えしか無い: 話題もページの種類も聞き直す（基本の組は覚え書きのまま）
  let b = await boot({ apiKey: 'sk-test', settings, responder: answer, idb: { rows: [base, await topicRow('t5'), await pageRow('p1')] } });
  let r = await b.ask({ type: 'judge', text });
  assert.equal(r.src, 'bg'); // 基本の組は覚え書きから
  assert.equal(r.tsrc, 'new'); // 話題は聞き直した
  await b.ask({ type: 'pagetype', url, title: 't', first: 'f' });
  assert.equal(b.calls.length, 2);
  assert.deepEqual(b.calls.map((c) => Object.keys(JSON.parse(c.init.body).questions).join(',')), [J.TOPICS.join(','), J.PAGE_KEYS.join(',')]);
  // 今の版の鍵で覚えた答えがある: どちらも聞かない
  b = await boot({ apiKey: 'sk-test', settings, responder: answer, idb: { rows: [base, await topicRow(J.TOPIC_VERSION), await pageRow(J.PAGE_VERSION)] } });
  r = await b.ask({ type: 'judge', text });
  assert.deepEqual([r.src, r.tsrc], ['bg', 'bg']);
  const p = await b.ask({ type: 'pagetype', url, title: 't', first: 'f' });
  assert.equal(p.src, 'bg');
  assert.equal(b.calls.length, 0);
});

test('カクヨム: 各話の本文は空行までのかたまりを作品の本文の組で、応援コメントはふつうの組で聞く。各話のページではページの種類を聞かない', () => {
  const c = readFileSync(new URL('../content.js', import.meta.url), 'utf8');
  const sites = c.slice(c.indexOf('const SITES'), c.indexOf('function privateHost'));
  assert.match(sites, /\{ host: \/\^kakuyomu\\\.jp\$\/, rules: \[\n\s+\{ post: '\.widget-episodeBody > p:not\(\.blank\)', textFn: kakuyomuText, fic: true \},\n\s+\{ post: '\.widget-cheerComment-body', text: 'p:not\(\.widget-cheerComment-buttons\)' \},\n\s+\], generic: true \}/);
  // 規則の行の種類: fic: true は作品の本文の組。ほかのふつうの行は、作品の本文のあるページでは site（ページの種類を聞かない）
  assert.match(c, /const kindOf = \(opt\) => \(opt && opt\.live \? \(settings\.joke \? 'livej' : 'live'\) : opt && opt\.fic \? 'fic' : pageKind\(\)\);/);
  assert.match(c, /\{ host: \/\^kakuyomu\\\.jp\$\/, path: \/\^\\\/works\\\/\[\^\/\]\+\\\/episodes\\\/\[\^\/\]\+\/, body: '\.widget-episodeBody'/);
  assert.match(c, /const ficBodyNow = \(\) => FIC_BODY\.find\(\(f\) => f\.host\.test\(host\) && \(!f\.path \|\| f\.path\.test\(location\.pathname\)\)\) \|\| null;/);
  assert.match(c, /if \(ficBodyNow\(\)\) return 'site';/);
  assert.ok(!/\bficBody\b(?!Now)/.test(c), '道を見ない ficBody が残っている');
  // かたまり: 空行で区切り、長いものは KAKU_MAX で分ける。先頭の行に data-jevhead
  const f = c.slice(c.indexOf('const KAKU_MAX'), c.indexOf('// skip = 拾わない投稿'));
  assert.match(f, /KAKU_MAX = 800/);
  assert.match(f, /p\.classList\.contains\('blank'\) \|\| !p\.textContent\.trim\(\)/);
  assert.match(f, /if \(cur\.length && len \+ n > KAKU_MAX\) flush\(\);/);
  assert.match(f, /setAttribute\('data-jevhead', ''\)/);
  // 同じ回の読み取りのうちは、本文全体を数え直さない（行ごとに数えると、長い話で重くなる）
  assert.match(f, /if \(m && m\.gen === kakuGen\) return m\.map\.get\(el\) \|\| '';/);
  assert.match(c, /function scanSite\(\) \{\n\s+if \(!site \|\| !active\(\)\) return;\n\s+kakuGen\+\+;/);
  // 同じ文の依頼がもう出ている行は、送る速さの枠を使わない（かたまりの行の数だけ遅くならない）
  assert.match(c, /const dup = pending\.has\(ckey\(st\.text, kindOf\(st\.opt\)\)\);\n\s+if \(!dup\) \{ if \(tokens < 1\) \{ waiting = true; continue; \} tokens -= 1; \}/);
  // たたんだとき、かたまりの 2 行目からは札を出さない。押すと同じ文の隣の行も開く
  const css = readFileSync(new URL('../content.css', import.meta.url), 'utf8');
  assert.match(css, /\.widget-episodeBody > p\[data-jevh="collapse"\]:not\(\[data-jevhead\]\) \{ display: none !important; \}/);
  assert.match(c, /for \(const sib of el\.parentElement\.children\) \{ const s2 = sib !== el && state\.get\(sib\); if \(s2 && s2\.text === st\.text\) apply\(sib\); \}/);
  const t = readFileSync(new URL('../tools/sites-check.mjs', import.meta.url), 'utf8');
  for (const w of ['kakuyomu.jp', '/works/1/episodes/2', 'BODYTEXT', 'CHEERTEXT', 'REPLYTEXT']) assert.ok(t.includes(w), w);
});

test('1 日の上限の欄: 区切りつき・全角の数も読む。読めない値は null（黙って既定に戻さない）。ポップアップは前の値のまま「数で入れてください」と出し、保存したら欄に書き戻す', () => {
  const f = globalThis.jevParseLimit;
  const want = { '20,000': 20000, '２０，０００': 20000, '２０、０００': 20000, '５。０００': 5000, '5.000': 5000, '5 000': 5000, abc: null, '20000': 20000, ' 300 ': 300, '1_000': 1000, "1'000": 1000, '1,00,000': 100000, '5 000': 5000, '１２３４５': 12345,
    '5.5': null, '12,34': null, '0': null, '-5': null, '': null, '20000件': null, ['9'.repeat(20)]: null, '1e4': null, '0x10': null };
  for (const [v, n] of Object.entries(want)) assert.equal(f(v), n, JSON.stringify(v));
  assert.equal(f(undefined), null);
  const p = readFileSync(new URL('../popup.js', import.meta.url), 'utf8');
  assert.ok(!/Number\(v\)|limitOf/.test(p), 'Number() で読む古い作りが残っている');
  assert.match(p, /const n = globalThis\.jevParseLimit\(e\.target\.value\);\n\s+limitBad\(n === null\);\n\s+if \(n !== null && !keepLimit\(n\)\) save\(\{ dailyLimit: n \}\);/);
  assert.match(p, /const done = n === null \|\| keepLimit\(n\) \? Promise\.resolve\(\) : save\(\{ dailyLimit: n \}\);/);
  assert.match(p, /e\.target\.value = ''; e\.target\.blur\(\); show\(\);/);
  const h = readFileSync(new URL('../popup.html', import.meta.url), 'utf8');
  assert.match(h, /<div id="limitBad"[^>]*data-i18n="p_limitBad" hidden>/);
  for (const l of ['ja', 'en', 'zh_CN', 'zh_TW', 'ko', 'es', 'pt_BR', 'fr', 'de']) assert.ok(JSON.parse(readFileSync(new URL(`../_locales/${l}/messages.json`, import.meta.url))).p_limitBad.message, l);
});
