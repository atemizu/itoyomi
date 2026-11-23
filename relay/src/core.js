// 中継の中身（Cloudflare に依らない部分。index.js が Durable Object と一緒に使い、テストは偽の Meter と偽の上流で動かす）。
// 受け取るもの:
//   /v1/judge  { text }                                    … 3.1.0 までの拡張機能。今の 3 問（q2）で聞く（前と同じ）
//   /v2/judge  { kind: 'base', set, text, nw? }            … 3.2.0。基本の組（set は決まった 8 つの名前）
//              { kind: 'topic', text, nw? }                … 話題の 7 問（t5）
//              { kind: 'page', url, title, first }         … ページの種類の 5 問
// 問いの文は中継の写し（questions.json）から組む。拡張機能から問いの文は受け取らない（受け取った欄は使わない）。
// nw（攻撃とみなさない語）は、文に入っていることなどを確かめてから、注の文に差し込む（確かめないと、任意の文を問いに足せる窓口になる）。
// 本文・URL・題・語は、保存もログ出力もしない。

export const DAY = () => new Date().toISOString().slice(0, 10); // UTC の日付（日本時間の午前 9 時に切り替わる）
const json = (obj, status = 200, extra = {}) =>
  new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra } });
const deny = (error, message, status = 429, extra = {}) => json({ error, message }, status, extra);

async function sha256hex(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
const clip = (v, n) => { let t = typeof v === 'string' ? v.slice(0, n) : ''; if (t.toWellFormed) t = t.toWellFormed(); return t; };

// 攻撃とみなさない語の確かめ。正しければ語の並び（無ければ []）、だめなら null
// 字の決まり（Q.NOTATTACK.bad）は拡張機能の JEV_NOTATTACK.bad の写し: 二重引用符のたぐい・制御文字・見えない書式の字・行と段落の区切り
const BAD = new WeakMap();
const badOf = (Q) => { let r = BAD.get(Q); if (!r) BAD.set(Q, (r = new RegExp(Q.NOTATTACK.bad, 'u'))); return r; };
export function checkWords(nw, text, Q) {
  if (nw === undefined) return [];
  const { maxLen, maxHits } = Q.NOTATTACK, BAD_CHARS = badOf(Q);
  if (!Array.isArray(nw) || nw.length > maxHits) return null;
  const t = String(text).toLowerCase(), seen = new Set();
  for (const w of nw) {
    if (typeof w !== 'string') return null;
    const n = [...w].length;
    if (n < 2 || n > maxLen || BAD_CHARS.test(w) || w.trim() !== w) return null;
    if (!t.includes(w.toLowerCase())) return null; // 文に入っていない語は受けない（拡張機能の jevNotAttackHits と同じ当て方）
    if (seen.has(w)) return null;
    seen.add(w);
  }
  return nw;
}
// 注の文（拡張機能の jevNotAttackNote と同じ文になる。写しの印を、引用符つきの語の並びに置き換える）
export function noteFor(words, Q) {
  const list = words.map((w) => `"${w}"`).join(', ');
  return words.length > 1 ? Q.NOTE.many.split(Q.NOTE.slotMany).join(list) : Q.NOTE.one.split(Q.NOTE.slotOne).join(list);
}
const withNote = (questions, words, Q) => {
  if (!words.length) return questions;
  const n = noteFor(words, Q), out = {};
  for (const [k, q] of Object.entries(questions)) out[k] = { ...q, instructions: q.instructions + n };
  return out;
};
// jev の返事に使用量が無いときの見積もり（トークン）。依頼の種類ごとの下限と、問いの文（英語。3 字で 1 トークンと多めに）と
// 中身（日本語もあるので 1 字で 1.5 トークンと多めに）の長さから出した値の、大きいほう
const GUESS = { v1: 1500, base: 2500, baseLong: 4000, topic: 3000, page: 2000 };
export const guessOf = (floor, questions, state) =>
  Math.max(floor, Math.ceil(JSON.stringify(questions).length / 3 + JSON.stringify(state).length * 1.5) + 300);
// IP の数え方: IPv6 は /64 ごと（1 回線に /64 がまるごと配られることが多く、1 つずつ数えると上限を逃れられる）
export function ipKey(ip) {
  const v4 = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(ip); // IPv4 と、IPv6 に包んだ IPv4（::ffff:1.2.3.4）は IPv4 のまま
  if (v4 || !ip.includes(':')) return v4 ? v4[1] : ip;
  const [head, tail = ''] = ip.toLowerCase().split('::');
  const h = head ? head.split(':') : [], t = tail ? tail.split(':') : [];
  const full = ip.includes('::') ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h;
  return full.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

// 依頼の中身 → { state, questions, guess } か { error }
export function buildUpstream(path, body, Q) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'JSON の形が違います' };
  if (path === '/v1/judge') {
    if (typeof body.text !== 'string' || !body.text.trim()) return { error: 'text がありません' };
    const state = clip(body.text, Q.MAX_TEXT);
    return { state, questions: Q.QUESTIONS, guess: guessOf(GUESS.v1, Q.QUESTIONS, state) };
  }
  const kind = body.kind;
  if (kind === 'page') {
    const url = clip(body.url, 300);
    if (!url) return { error: 'url がありません' };
    const state = { url, title: clip(body.title, 200), first_texts: clip(body.first, 900) };
    return { state, questions: Q.PAGE, guess: guessOf(GUESS.page, Q.PAGE, state) };
  }
  if (kind !== 'base' && kind !== 'topic') return { error: '依頼の種類が違います' };
  if (typeof body.text !== 'string' || !body.text.trim()) return { error: 'text がありません' };
  const text = clip(body.text, Q.MAX_TEXT);
  const words = checkWords(body.nw, text, Q);
  if (!words) return { error: '攻撃とみなさない語の形が違います' };
  if (kind === 'topic') { const questions = withNote(Q.TOPICS, words, Q), state = { post: text }; return { state, questions, guess: guessOf(GUESS.topic, questions, state) }; }
  if (typeof body.set !== 'string' || !Object.hasOwn(Q.SETS, body.set)) return { error: '組の名前が違います' };
  const questions = withNote(Q.SETS[body.set], words, Q);
  return { state: text, questions, guess: guessOf(/^(nico|live)/.test(body.set) ? GUESS.baseLong : GUESS.base, questions, text) };
}

export async function handle(req, env, ctx, Q) {
  const url = new URL(req.url);
  if (url.pathname === '/health') return json({ ok: true, enabled: env.ENABLED === '1', qv: Q.QUESTION_VERSION, sets: Object.keys(Q.SETS), tv: Q.TOPIC_VERSION, pv: Q.PAGE_VERSION });
  const v2 = url.pathname === '/v2/judge';
  if ((url.pathname !== '/v1/judge' && !v2) || req.method !== 'POST') return json({ error: 'not_found' }, 404);

  if (env.ENABLED !== '1') {
    return deny('free_tier_ended', '無料枠は終了しました。ご自身の TypeSafe API キーを設定すれば引き続き使えます。', 503);
  }
  // ブラウザの拡張機能から以外（ページ上のスクリプト等）は受けない。偽装は容易なので、本当の歯止めは下の上限
  const origin = req.headers.get('origin') || '';
  if (!/^(chrome|moz|safari-web)-extension:\/\//.test(origin)) return deny('forbidden', '拡張機能からの要求ではありません', 403);

  const id = req.headers.get('x-install-id') || '';
  if (!/^[0-9a-f]{32}$/.test(id)) return deny('bad_request', 'X-Install-Id が不正です', 400);

  let body;
  try {
    const raw = await req.text();
    if (raw.length > 20000) return deny('bad_request', '大きすぎます', 413);
    body = JSON.parse(raw);
  } catch { return deny('bad_request', 'JSON ではありません', 400); }
  const up0 = buildUpstream(url.pathname, body, Q);
  if (up0.error) return deny('bad_request', up0.error, 400);

  const perId = Number(env.PER_ID_USD), perIp = Number(env.PER_IP_USD), maxIds = Number(env.MAX_IDS_PER_IP), total = Number(env.TOTAL_USD);
  const day = DAY();
  const ip = req.headers.get('cf-connecting-ip') || 'unknown';
  const ipStub = env.METER.get(env.METER.idFromName(`ip:${day}:${await sha256hex(`${day}|${ipKey(ip)}`)}`));
  const idStub = env.METER.get(env.METER.idFromName(`id:${day}:${id}`));
  // 全体の数え役は日付つきの名前（Meter は最初の add から 36 時間後に中身を消すので、日付の無い名前だと UTC の日で切り替わらない）
  const totalStub = env.METER.get(env.METER.idFromName(`total:${day}`));

  let ipc, idc, totc;
  try {
    [ipc, idc, totc] = await Promise.all([ipStub.check('ip', perIp, id, maxIds), idStub.check('id', perId), totalStub.check('total', total)]);
  } catch {
    // 数え役に届かない（Cloudflare の側の上限・障害）: 数えずに通すと上限が効かないので、止める（3.1.0 も知っている符号）
    console.error('meter'); // 中身は出さない
    return deny('free_tier_unavailable', '無料枠は今使えません。ご自身の API キーを設定すれば使えます。', 503);
  }
  // 全体の上限: 3.2.0 には新しい符号。3.1.0（/v1）には、3.1.0 が知っている符号（15 分休む）を返す（知らない符号だと聞き直し続けるため）
  if (!totc.ok) {
    return v2 ? deny('total_limit', '今日は無料枠の全体の上限に達しました。日本時間の午前 9 時に戻ります。', 503, { 'retry-after': '3600' })
      : deny('free_tier_unavailable', '無料枠は今使えません。ご自身の API キーを設定すれば使えます。', 503);
  }
  if (!idc.ok) return deny('user_limit', '今日の無料枠の上限に達しました。日本時間の午前 9 時に戻ります。', 429, { 'retry-after': '3600' });
  if (!ipc.ok) return deny(ipc.reason === 'ip_ids' ? 'ip_ids' : 'ip_limit', 'この回線からの利用が多いため、今日はこれ以上受けられません。', 429, { 'retry-after': '3600' });

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 12000);
  let up, data = null;
  try {
    up = await fetch(env.UPSTREAM, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.TYPESAFE_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'jev-latest', state: up0.state, questions: up0.questions }),
      signal: ctl.signal,
    });
    data = await up.json().catch(() => null);
  } catch {
    return deny('upstream_unreachable', 'jev に接続できませんでした', 504);
  } finally { clearTimeout(timer); }

  // こちらのキーや残高の問題を、利用者に詳しく見せない（開発者はダッシュボードで気づく）
  if (up.status === 401 || up.status === 402 || up.status === 403) {
    console.error('upstream', up.status); // 本文は出さない
    return deny('free_tier_unavailable', '無料枠は今使えません。ご自身の API キーを設定すれば使えます。', 503);
  }
  if (!up.ok) {
    const extra = {};
    const ra = up.headers.get('retry-after'); if (ra) extra['retry-after'] = ra;
    return json({ error: 'upstream_error', status: up.status }, up.status === 429 ? 429 : 502, extra);
  }

  const tokens = data && data.usage && Number(data.usage.input_tokens);
  const usd = (tokens > 0 ? tokens : up0.guess) * Number(env.PRICE_PER_MTOK) / 1e6; // usage が無いときは多めに数える
  // 確かめてから足すので、同時に来た分だけ上限を少し越える（1 件は約 0.0001 ドル）。1 人・IP・全体のどれも同じ後払い
  ctx.waitUntil(Promise.all([ipStub.add(usd), idStub.add(usd), totalStub.add(usd)]).catch(() => console.error('meter add')));
  const left = Math.max(0, perId - idc.spent - usd);
  return new Response(JSON.stringify(data), {
    status: 200,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-budget-left-usd': left.toFixed(4), 'x-budget-total-usd': String(perId) },
  });
}
