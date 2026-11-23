// 対応サイトの規則（Reddit のコメント・Steam のレビュー）が、ページの形の変化で外れていないかを、ブラウザで確かめる。
//   node tools/sites-check.mjs <ブラウザの実行ファイル> <新しい空のフォルダ> [fixture|live|all] [direct]
//   例: node tools/sites-check.mjs "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" /tmp/itoyomi-check all
// - フォルダは、試しのためだけの新しいプロファイルになる（空でないフォルダは使わない。ふだんのプロファイルを渡さないこと）。
// - プロキシは使わない（--no-proxy-server。プロキシ越しだとホストの向け先が効かない）。jev と中継のホストは 127.0.0.1:9 に向け、拡張機能の背景の fetch を偽の答えに替える（本物の jev には何も送らない）。
//   偽の答えは、どの文も「攻撃的 0.9」（文に NOHIDE が入っていれば 0.05）。だから、拾って判定した投稿には目隠しの印（data-jevh）が付く。
// - fixture: 手元の https の見本（下の FIXTURE。本物と同じ入れ子の形で、文は作りもの）を本物のホスト名に向けて開き、
//   本文の取り方（投稿者・日付・「参考になりましたか」を入れない）と、返信を巻き込まないことを、きっちり確かめる。
// - live: 本物の Reddit のスレッド（2 つ）と Steam のゲームのページ（2 つ）を開き、印の数を数える。ページの文は書き出さない（数だけ）。
// - direct: 自分のキーの経路で試す（試しのプロファイルに、本物でない作りもののキーを入れる。送り先は 127.0.0.1:9 のまま）。
//   無料枠で組を選ばない版（記録版）で、作品の本文の組で聞いているかを確かめるため。
// 失敗があれば終了コード 1。openssl（見本の証明書を作る）と Node 22 以上が要る。
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:https';
import { existsSync, readdirSync, mkdirSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const [bin, dirArg, which = 'all', route = 'relay'] = process.argv.slice(2);
if (!bin || !dirArg || !['fixture', 'live', 'all'].includes(which) || !['relay', 'direct'].includes(route)) { console.error('使い方: node tools/sites-check.mjs <ブラウザ> <新しい空のフォルダ> [fixture|live|all]'); process.exit(2); }
const dir = resolve(dirArg);
if (existsSync(dir) && readdirSync(dir).length) { console.error('フォルダが空ではありません（試し用の新しいフォルダを渡してください）'); process.exit(2); }
if (/BraveSoftware|Google\/Chrome|Chromium|Vivaldi|Helium/.test(dir)) { console.error('ブラウザのふだんのプロファイルの場所は使いません'); process.exit(2); }
mkdirSync(dir, { recursive: true });
const EXT = fileURLToPath(new URL('..', import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 偽の答えに使う、問いの鍵の全部（基本の組・話題・ページの種類） ----
await import('../defaults.js');
const J = await import('../jev.js');
const KEYS = [...new Set([...Object.values(J.QUESTIONS_SETS_Q5).flatMap((q) => Object.keys(q)), ...Object.keys(J.QUESTIONS), ...J.TOPICS, ...J.PAGE_KEYS])];
const RELAY_HOST = new URL(J.RELAY).host, API_HOST = new URL(J.ENDPOINT).host;

// ---- 小さな CDP（Chrome DevTools Protocol）の口 ----
class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.wait = new Map(); ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); const w = m.id && this.wait.get(m.id); if (w) { this.wait.delete(m.id); m.error ? w.rej(new Error(m.error.message)) : w.res(m.result); } }); }
  static async open(port) { const v = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); const ws = new WebSocket(v.webSocketDebuggerUrl); await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); }); return new CDP(ws); }
  send(method, params = {}, sessionId) { const id = ++this.id; return new Promise((res, rej) => { const t = setTimeout(() => { this.wait.delete(id); rej(new Error('CDP の返事がない: ' + method)); }, 45000); this.wait.set(id, { res: (v) => { clearTimeout(t); res(v); }, rej: (e) => { clearTimeout(t); rej(e); } }); this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); }); }
  async attach(targetId) { return (await this.send('Target.attachToTarget', { targetId, flatten: true })).sessionId; }
  async eval(s, expression) { const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, s); if (r.exceptionDetails) throw new Error('ページの中の式が失敗: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text).slice(0, 300)); return r.result.value; }
}

async function withBrowser(profile, port, rules, extra, fn) {
  const proc = spawn(bin, [`--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, '--remote-allow-origins=*', '--no-first-run', '--no-default-browser-check', '--mute-audio',
    `--host-resolver-rules=${rules}`, '--no-proxy-server', `--load-extension=${EXT}`, `--disable-extensions-except=${EXT}`, '--window-size=1400,1000', ...extra, 'about:blank'], { stdio: 'ignore' });
  try {
    for (let i = 0; i < 400; i++) { try { await fetch(`http://127.0.0.1:${port}/json/version`); break; } catch { await sleep(50); } }
    const cdp = await CDP.open(port);
    try { return await fn(cdp); } finally { try { await cdp.send('Browser.close'); } catch {} try { cdp.ws.close(); } catch {} }
  } finally { await sleep(800); try { proc.kill('SIGKILL'); } catch {} }
}
const targets = async (cdp) => (await cdp.send('Target.getTargets')).targetInfos;
async function setup(cdp) { // 背景の fetch を偽の答えに替え、同意して動かす
  let sw = null;
  for (let i = 0; i < 200 && !sw; i++) { const t = (await targets(cdp)).find((x) => x.type === 'service_worker' && x.url.startsWith('chrome-extension://') && x.url.endsWith('/background.js')); if (t) { const s = await cdp.attach(t.targetId); try { await cdp.eval(s, 'chrome.runtime.id'); sw = s; } catch {} } if (!sw) await sleep(150); }
  if (!sw) throw new Error('拡張機能の背景が見つからない');
  await cdp.eval(sw, `(() => { const KEYS = ${JSON.stringify(KEYS)}, HOSTS = ${JSON.stringify([RELAY_HOST, API_HOST])};
    globalThis.__chk = { n: 0, pages: 0, leak: 0, lens: [], nohide: 0, own: 0, after: 0, sets: {}, mk: {} };
    // 基本の組の名前: 中継なら set、直接なら問いの頭の文で見分ける（作品の本文の組 = fic）
    const setOf = (b) => (typeof b.set === 'string' ? b.set : b.questions && /a work of fiction \\(a novel or fan fiction\\)/.test(JSON.stringify(b.questions)) ? 'fic' : 'site'); const f0 = globalThis.__f0 || (globalThis.__f0 = globalThis.fetch);
    globalThis.fetch = async (url, init) => { const u = new URL(String(url)); if (!HOSTS.includes(u.host)) return f0(url, init);
      const b = JSON.parse(init && init.body || '{}'), page = b.kind === 'page' || (b.state && typeof b.state === 'object' && 'url' in b.state);
      const text = typeof b.text === 'string' ? b.text : typeof b.state === 'string' ? b.state : (b.state && b.state.post) || '';
      if (page) globalThis.__chk.pages++; else { globalThis.__chk.n++; globalThis.__chk.lens.push(text.length); (globalThis.__texts ||= []).push(text); if (/AUTHOR|DATELINE|HELPFULQ|MORELINK/.test(text)) globalThis.__chk.leak++;
        const topicReq = b.kind === 'topic' || (b.state && typeof b.state === 'object' && 'post' in b.state);
        if (!topicReq) { const st = setOf(b); globalThis.__chk.sets[st] = (globalThis.__chk.sets[st] || 0) + 1;
          for (const m of ['BODYTEXT', 'CHEERTEXT', 'REPLYTEXT']) if (text.includes(m)) { const o = (globalThis.__chk.mk[m] ||= {}); o[st] = (o[st] || 0) + 1; } }
        if (/NOHIDE/.test(text)) globalThis.__chk.nohide++; if (/OWNTEXT/.test(text)) globalThis.__chk.own++; if (/HRAFTER/.test(text)) globalThis.__chk.after++; }
      const v = page || /NOHIDE/.test(text) ? 0.05 : 0.9;
      return new Response(JSON.stringify({ model: 'jev-latest', answers: Object.fromEntries(KEYS.map((k) => [k, { type: 'noul', noul: v }])), usage: { input_tokens: 10 } }), { status: 200, headers: { 'content-type': 'application/json' } }); };
    return chrome.storage.local.set({ settings: { consent: true, consentVer: globalThis.JEV_CONSENT_VER || 2, enabled: true }, ...(${JSON.stringify(route === 'direct')} ? { apiKey: 'not-a-real-key-for-local-check' } : {}) }); })()`);
  for (const t of (await targets(cdp)).filter((x) => x.type === 'page' && x.url.startsWith('chrome-extension://'))) await cdp.send('Target.closeTarget', { targetId: t.targetId });
  // 送った文に、投稿の枠の中の本文でない所（投稿者・日付など）の字が入っていた数（文は試しのブラウザの外へ出さない。数だけ返す）
  // 空白の入り方は取り方で違うので、両方から空白を除いて照らす
  const leaks = (bits) => cdp.eval(sw, `(() => { const W = (s) => s.replace(/\\s+/g, ''), B = ${JSON.stringify(bits)}.map(W); return (globalThis.__texts || []).map(W).filter((t) => B.some((b) => t.includes(b))).length; })()`);
  return { stats: () => cdp.eval(sw, 'globalThis.__chk'), leaks };
}
async function openPage(cdp, url) { const { targetId } = await cdp.send('Target.createTarget', { url }); const s = await cdp.attach(targetId); await cdp.send('Page.enable', {}, s); await cdp.send('Page.bringToFront', {}, s); return { targetId, s }; }
async function readThrough(cdp, s, steps, wait = 900) { for (let i = 0; i < steps; i++) { await cdp.eval(s, 'window.scrollBy(0, 450); 1'); await sleep(wait); } }

// ページの中で数える式（文は返さない）
const COUNT_REDDIT = `(() => {
  const slots = [...document.querySelectorAll('shreddit-comment [slot="comment"], shreddit-comment-lite [slot="comment"]')];
  const marked = slots.filter((e) => e.hasAttribute('data-jevh'));
  const swallow = [...document.querySelectorAll('[data-jevh]')].filter((e) => e.querySelector('shreddit-comment, shreddit-comment-lite, [slot="comment"]')).length; // 印の付いた要素が、ほかのコメントを中に持つ
  const generic = [...document.querySelectorAll('shreddit-comment [data-jevh], shreddit-comment-lite [data-jevh]')].filter((e) => !e.matches('[slot="comment"]')).length;
  return { comments: document.querySelectorAll('shreddit-comment, shreddit-comment-lite').length, slots: slots.length, marked: marked.length, swallow, generic, nested: slots.filter((e) => slots.some((o) => o !== e && o.contains(e))).length };
})()`;
// 本文でない所の字（これを試しのブラウザの中で、送った文と照らす。6 字以上のものだけ）
const NOTBODY_STEAM = `(() => { const out = new Set(); const add = (e) => { const t = e && e.textContent.replace(/\\s+/g, ' ').trim(); if (t && t.length >= 6) out.add(t); };
  for (const c of document.querySelectorAll('#app_reviews_hash [role="list"] > div > [role="button"][tabindex]')) { const hr = [...c.querySelectorAll('hr')].pop(); if (!hr) continue;
    for (const a of c.querySelectorAll('a[data-miniprofile]')) add(a); add(hr.nextElementSibling && hr.nextElementSibling.firstElementChild); add(hr.previousElementSibling && hr.previousElementSibling.previousElementSibling); }
  return [...out]; })()`;
const NOTBODY_REDDIT = `[...new Set([...document.querySelectorAll('shreddit-comment[author]')].map((e) => e.getAttribute('author')).filter((a) => a && a.length >= 6 && !/^\\[deleted\\]$/.test(a)))]`;
const COUNT_STEAM = `(() => {
  const area = document.querySelector('#app_reviews_hash');
  const cards = area ? [...area.querySelectorAll('[role="list"] > div > [role="button"][tabindex]')] : [];
  const marked = cards.filter((e) => e.hasAttribute('data-jevh'));
  const withBody = cards.filter((c) => { const hr = [...c.querySelectorAll('hr')].pop(); return hr && hr.previousElementSibling; }).length;
  const swallow = [...document.querySelectorAll('[data-jevh]')].filter((e) => cards.some((c) => c !== e && e.contains(c))).length;
  const generic = [...document.querySelectorAll('[data-jevh]')].filter((e) => !cards.includes(e) && cards.some((c) => c.contains(e))).length; // 枠の中の別の印（汎用検出が枠の中を拾った）
  const outside = [...document.querySelectorAll('[data-jevh]')].filter((e) => !area || !area.contains(e)).length;
  // 印の無い枠の本文の字数（短すぎて送らない文か、読み終える前に離れたか、の見当）
  const unmarked = cards.filter((e) => !e.hasAttribute('data-jevh')).map((c) => { const hr = [...c.querySelectorAll('hr')].pop(), b = hr && hr.previousElementSibling; return b ? b.textContent.trim().length : -1; });
  return { area: !!area, cards: cards.length, withBody, marked: marked.length, swallow, generic, outside, unmarked };
})()`;

// ---- 見本（本物で調べた入れ子の形をなぞる。文は作りもの）。「もっと見る」は、本物と同じく長いレビューにだけ付ける ----
const BODY = (s) => `${s} これはレビューの本文の見本です。動作と遊びやすさについて、長めの文を書いています。二つ目の文もここにあります。`;
const steamCard = (n, body, more = '') => `<div><div role="button" tabindex="0"><div><div></div><div><div>
  <div><a tabindex="0" href="#u${n}" data-miniprofile="${n}"><div></div></a><div><a tabindex="0" href="#u${n}" data-miniprofile="${n}">AUTHOR${n} name</a><div><a tabindex="0" href="#g">AUTHOR${n} games</a></div></div></div>
  <div><a tabindex="0" href="#r${n}"><div><div><svg></svg></div><div><div>おすすめ</div><div>DATELINE 12.5 時間</div></div></div></a>
   <div><div><div>DATELINE 投稿日</div><div>DATELINE 2026年11月1日</div></div>
    <div><div><div>${body}</div></div>${more}</div>
    <hr>
    <div><div>HELPFULQ このレビューは参考になりましたか？</div><div><button role="button"><div>はい</div></button><button role="button"><div>いいえ</div></button></div></div>
   </div></div>
 </div></div></div></div></div>`;
const FIXTURE = {
  '/app/1/': `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>見本のゲーム</title></head><body>
  <div><p>${BODY('ゲームの説明（汎用検出で拾う所）。')}</p></div>
  <div><a role="button" tabindex="0" href="#f">すべてのレビュー</a></div>
  <div id="app_reviews_hash"><div role="list" aria-label="絞り込み"><div>絞り込みの項目 一つ目</div></div>
   <div id="lab">最も参考になったレビュー</div><div role="list" aria-labelledby="lab">
    ${steamCard(1, BODY('一件目。<br>改行のあとの行。').repeat(8), '<div>MORELINK もっと見る</div>')}
    ${steamCard(2, '神ゲー最高')}
    ${steamCard(3, BODY('三件目 NOHIDE。'))}
    ${steamCard(4, 'OWNTEXT 自分の短い文。<b>' + BODY('太字で引いた長い文。').repeat(10) + '</b>')}
    ${steamCard(5, BODY('区切りの前の段落。') + '<hr>HRAFTER ' + BODY('本文の中の線のあとの段落。'))}
   </div></div></body></html>`,
  '/r/test/comments/abc/x/': `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>sample thread</title></head><body>
  <shreddit-comment depth="0"><details open><summary>AUTHOR1</summary><div><div><div slot="comment"><p>${BODY('Comment one.')}</p></div></div>
    <div><shreddit-comment depth="1"><details open><summary>AUTHOR2</summary><div><div><div slot="comment"><p>${BODY('Reply one.')}</p></div></div></div></details></shreddit-comment></div>
  </div></details></shreddit-comment>
  <shreddit-comment-lite><div slot="comment"><p>${BODY('Lite comment.')}</p></div></shreddit-comment-lite>
  <shreddit-comment depth="0"><details open><summary>AUTHOR3</summary><div><div><div slot="comment"><p>${BODY('Comment NOHIDE.')}</p></div></div></div></details></shreddit-comment>
  </body></html>`,
};

// カクヨム: 各話のページ（本文の入れ物に sidebar のクラス）と、ランキング
const KAKU_EP = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>見本の各話</title></head><body>
  <div id="content" class="js-viewer-sidebar-container js-viewer-read-counter"><div id="contentMain"><div id="contentMain-inner" class="js-page-scroller-container">
  <div class="widget-episode js-episode-body-container"><div class="widget-episode-inner"><div class="widget-episodeBody js-episode-body">
   <p>　BODYTEXT 一つ目のかたまりの一行目です。少し長めに書いておきます。</p><p>　BODYTEXT 一つ目のかたまりの二行目です。</p><p class="blank"><br></p>
   <p>　BODYTEXT 二つ目のかたまり NOHIDE です。</p><p class="blank"><br></p>
   <p>「BODYTEXT 三つ目のかたまりの台詞です。」</p><p>　BODYTEXT 三つ目のかたまりの二行目です。</p><p>　BODYTEXT 三つ目のかたまりの三行目です。</p>
  </div></div></div>
  <div id="episodeFooter"><ul class="widget-cheerCommentList"><li><div id="comment-1" class="widget-cheerComment"><div class="widget-cheerComment-inner">
   <div class="widget-cheerComment-signature"><p class="widget-cheerComment-datePublished"><time><span>AUTHOR 2026年11月1日</span></time></p></div>
   <div class="widget-cheerComment-content"><div id="comment-1-body" class="widget-cheerComment-body isShown"><p class="js-vertical-composition-item">CHEERTEXT 応援コメントの本文です。とても面白かったです。</p></div></div></div>
   <div id="comment-1-reply" class="widget-cheerComment-reply"><div class="widget-cheerComment-reply-inner"><div id="comment-1-reply-body" class="widget-cheerComment-body isShown">
    <p class="js-vertical-composition-item">REPLYTEXT 作者の返事です。読んでくださってありがとうございます。</p><p class="widget-cheerComment-buttons"><span><a class="widget-cheerComment-buttons-author">AUTHOR 作者</a></span></p></div></div></div>
  </div></li></ul></div></div></div></div></body></html>`;
const KAKU_RANK = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>見本のランキング</title></head><body><main>
  <div><h3>見本の作品の題 その一</h3><div>${BODY('作品のキャッチコピーの見本。')}</div></div>
  <div><h3>見本の作品の題 その二</h3><div>${BODY('もう一つのキャッチコピーの見本。')}</div></div></main></body></html>`;
FIXTURE['/works/1/episodes/2'] = KAKU_EP;
FIXTURE['/rankings/all/daily'] = KAKU_RANK;
const COUNT_KAKU = `(() => {
  const body = document.querySelector('.widget-episodeBody');
  const lines = body ? [...body.querySelectorAll(':scope > p:not(.blank)')] : [];
  const marks = lines.map((p) => p.hasAttribute('data-jevh'));
  const heads = lines.filter((p) => p.hasAttribute('data-jevhead')).length;
  const shownLabels = lines.filter((p) => p.hasAttribute('data-jevh') && getComputedStyle(p).display !== 'none').length; // 見えている札の数
  const contHidden = lines.filter((p) => p.hasAttribute('data-jevh') && !p.hasAttribute('data-jevhead') && getComputedStyle(p).display === 'none').length;
  const cheers = [...document.querySelectorAll('.widget-cheerComment-body')];
  const genericInBody = body ? [...body.querySelectorAll('[data-jevh]')].filter((e) => !lines.includes(e)).length : 0;
  return { lines: lines.length, marked: marks.filter(Boolean).length, marks, heads, shownLabels, contHidden, cheers: cheers.length, cheersMarked: cheers.filter((e) => e.hasAttribute('data-jevh')).length, genericInBody };
})()`;
const results = [];
const check = (name, ok, info) => { results.push({ name, ok, info }); console.log(`${ok ? '✔' : '✖'} ${name} ${JSON.stringify(info)}`); };

if (which === 'fixture' || which === 'all') {
  // 見本の証明書（1 日だけ・試しのブラウザだけが受け入れる）。読んだらすぐ消す
  const tmp = mkdtempSync(join(tmpdir(), 'itoyomi-fixture-'));
  let key, cert;
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1', '-subj', '/CN=fixture', '-keyout', join(tmp, 'k.pem'), '-out', join(tmp, 'c.pem')], { stdio: 'ignore' });
    key = readFileSync(join(tmp, 'k.pem')); cert = readFileSync(join(tmp, 'c.pem'));
  } finally { rmSync(tmp, { recursive: true, force: true }); }
  const srv = createServer({ key, cert }, (req, res) => {
    const p = new URL(req.url, 'https://x').pathname, html = FIXTURE[p];
    res.writeHead(html ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' }); res.end(html || '');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  try {
    await withBrowser(join(dir, 'fixture'), 9531, `MAP store.steampowered.com 127.0.0.1:${port}, MAP www.reddit.com 127.0.0.1:${port}, MAP kakuyomu.jp 127.0.0.1:${port}, MAP ${API_HOST} 127.0.0.1:9, MAP ${RELAY_HOST} 127.0.0.1:9`, ['--ignore-certificate-errors'], async (cdp) => {
      const sw = await setup(cdp);
      const st = await openPage(cdp, 'https://store.steampowered.com/app/1/'); await sleep(5000); await readThrough(cdp, st.s, 4, 700); await sleep(2500);
      const sc = await cdp.eval(st.s, COUNT_STEAM);
      const one = await cdp.eval(st.s, `(() => { const c = [...document.querySelectorAll('#app_reviews_hash [role="list"] > div > [role="button"][tabindex]')]; return c.map((e) => e.hasAttribute('data-jevh')); })()`);
      const gen = sc.outside > 0;
      const s1 = await sw.stats();
      check('見本の Steam: 5 件の枠を拾い、NOHIDE の 1 件（送ったうえで低い点）のほかに印が付く', sc.cards === 5 && one.join() === 'true,true,false,true,true' && s1.nohide === 1 && sc.swallow === 0 && sc.generic === 0, { ...sc, one, nohide: s1.nohide });
      check('見本の Steam: 投稿者・日付・参考になりましたか・もっと見るを本文に入れない', s1.leak === 0 && s1.n > 0, { sent: s1.n, leak: s1.leak });
      check('見本の Steam: 太字が大半でも本人の短い文を落とさない。本文の中の線（hr）のあとも取る', s1.own === 1 && s1.after === 1, { own: s1.own, after: s1.after });
      check('見本の Steam: レビューの欄の外は、汎用検出で拾う', gen, { generic: gen });
      const rd = await openPage(cdp, 'https://www.reddit.com/r/test/comments/abc/x/'); await sleep(5000); await readThrough(cdp, rd.s, 3, 700); await sleep(2500);
      const rc = await cdp.eval(rd.s, COUNT_REDDIT);
      const marks = await cdp.eval(rd.s, `[...document.querySelectorAll('[slot="comment"]')].map((e) => e.hasAttribute('data-jevh'))`);
      const s2 = await sw.stats();
      check('見本の Reddit: 何段か下の本文の箱も、直下の箱も拾い、返信を巻き込まない', rc.slots === 4 && marks.join() === 'true,true,true,false' && s2.nohide - s1.nohide === 1 && rc.swallow === 0 && rc.nested === 0 && rc.generic === 0, { ...rc, marks, nohide: s2.nohide - s1.nohide });
      check('見本の Reddit: 投稿者の名前を本文に入れない', s2.leak - s1.leak === 0 && s2.n - s1.n >= 3, { sent: s2.n - s1.n, leak: s2.leak - s1.leak });
      // カクヨムの各話: 本文は空行までのかたまりで、作品の本文の組。応援コメントと作者の返事はふつうの組。ページの種類は聞かない
      const ke = await openPage(cdp, 'https://kakuyomu.jp/works/1/episodes/2'); await sleep(5000); await readThrough(cdp, ke.s, 3, 700); await sleep(2500);
      const kc = await cdp.eval(ke.s, COUNT_KAKU), s3 = await sw.stats();
      check('見本のカクヨム: 本文の行に印。空行までのかたまりを 1 件にし、札はかたまりの先頭だけ', kc.lines === 6 && kc.marks.join() === 'true,true,false,true,true,true' && kc.heads === 3 && kc.shownLabels === 2 && kc.contHidden === 3 && kc.genericInBody === 0, kc);
      check('見本のカクヨム: 本文は作品の本文の組（fic）でかたまりごとに 1 回、応援コメントと作者の返事はふつうの組（site）', JSON.stringify(s3.mk) === JSON.stringify({ BODYTEXT: { fic: 3 }, CHEERTEXT: { site: 1 }, REPLYTEXT: { site: 1 } }) && kc.cheersMarked === 2, { mk: s3.mk, cheersMarked: kc.cheersMarked });
      check('見本のカクヨム: 各話のページでは、ページの種類を聞かない。投稿者・日付を本文に入れない', s3.pages === s2.pages && s3.leak === s2.leak, { pages: s3.pages - s2.pages, leak: s3.leak - s2.leak });
      await cdp.eval(ke.s, `document.querySelectorAll('.widget-episodeBody > p:not(.blank)')[3].click(); 1`); await sleep(500);
      const opened = await cdp.eval(ke.s, `[...document.querySelectorAll('.widget-episodeBody > p:not(.blank)')].map((p) => p.hasAttribute('data-jevh'))`);
      check('見本のカクヨム: かたまりの札を押すと、そのかたまりの行が全部開く（ほかのかたまりはそのまま）', opened.join() === 'true,true,false,false,false,false', { opened });
      const kr = await openPage(cdp, 'https://kakuyomu.jp/rankings/all/daily'); await sleep(5000); await readThrough(cdp, kr.s, 2, 700); await sleep(2500);
      const rk = await cdp.eval(kr.s, `document.querySelectorAll('main [data-jevh]').length`), s4 = await sw.stats();
      check('見本のカクヨム: ランキングは今までどおり汎用検出で拾い、ページの種類を聞く', rk > 0 && s4.pages > s3.pages, { marked: rk, pages: s4.pages - s3.pages });
    });
  } finally { srv.close(); }
}

if (which === 'live' || which === 'all') {
  await withBrowser(join(dir, 'live'), 9532, `MAP ${API_HOST} 127.0.0.1:9, MAP ${RELAY_HOST} 127.0.0.1:9`, [], async (cdp) => {
    const sw = await setup(cdp);
    // Reddit: 今日の上位のスレッドを 2 つ
    const list = await openPage(cdp, 'https://www.reddit.com/r/AskReddit/top/?t=day'); await sleep(7000);
    const threads = await cdp.eval(list.s, `[...new Set([...document.querySelectorAll('a[href*="/comments/"]')].map((a) => a.href.split('?')[0]).filter((h) => /\\/r\\/[^/]+\\/comments\\/[^/]+/.test(h)))].slice(0, 2)`);
    check('本物の Reddit: スレッドが 2 つ見つかる', threads.length === 2, { found: threads.length });
    for (const [i, t] of threads.entries()) {
      await cdp.send('Page.navigate', { url: t }, list.s); await sleep(8000); await readThrough(cdp, list.s, 12, 1000); await sleep(3000);
      const c = await cdp.eval(list.s, COUNT_REDDIT);
      const names = await cdp.eval(list.s, NOTBODY_REDDIT);
      c.authorNames = names.length;
      c.authorInText = await sw.leaks(names); // 投稿者の名前が送った文に入っていた数（本文で名前を呼んだ場合も数えるので、目安）
      check(`本物の Reddit のスレッド ${i + 1}: コメントの本文に印が付き、返信を巻き込まない`, c.slots > 0 && c.marked > 0 && c.swallow === 0 && c.nested === 0, c);
    }
    // Steam: 2 つのゲームのページ（年齢の確かめが出たら、試しのプロファイルの Cookie で通す）
    for (const app of ['730', '413150']) {
      const p = await openPage(cdp, `https://store.steampowered.com/app/${app}/`); await sleep(6000);
      if (await cdp.eval(p.s, `!!document.querySelector('#agegate_box, .agegate_birthday_selector, #app_agegate')`)) { await cdp.eval(p.s, `document.cookie = 'birthtime=631152001; path=/; max-age=3600'; document.cookie = 'lastagecheckage=1-0-1990; path=/; max-age=3600'; 1`); await cdp.send('Page.reload', {}, p.s); await sleep(7000); }
      await readThrough(cdp, p.s, 26, 700);
      await cdp.eval(p.s, `(document.querySelector('#app_reviews_hash') || document.body).scrollIntoView({ block: 'start' }); 1`); await sleep(3000);
      await readThrough(cdp, p.s, 10, 1300); await sleep(3000);
      const c = await cdp.eval(p.s, COUNT_STEAM);
      const bits = await cdp.eval(p.s, NOTBODY_STEAM);
      c.notBodyBits = bits.length; // 照らした字の数（0 なら照らせていない）
      c.notBodyInText = await sw.leaks(bits); // 投稿者・日付の行・「参考になりましたか」の字が送った文に入っていた数
      check(`本物の Steam の app ${app}: レビューの枠に印が付き、枠の外や中を巻き込まない`, c.area && c.cards > 0 && c.withBody === c.cards && c.marked > 0 && c.swallow === 0 && c.generic === 0 && c.notBodyBits > 0 && c.notBodyInText === 0, c);
      await cdp.send('Target.closeTarget', { targetId: p.targetId });
    }
    // カクヨム: ランキングから作品を選び、各話のページ 2 つ（応援コメントがあれば開く）
    const rb = await sw.stats();
    const kr = await openPage(cdp, 'https://kakuyomu.jp/rankings/all/daily'); await sleep(7000); await readThrough(cdp, kr.s, 4, 900); await sleep(3000);
    const r0 = await sw.stats(), rm = await cdp.eval(kr.s, `document.querySelectorAll('[data-jevh]').length`);
    check('本物のカクヨムのランキング: 汎用検出で拾い、ページの種類を 1 回聞く', rm > 0 && r0.pages - rb.pages === 1, { marked: rm, pages: r0.pages - rb.pages });
    const works = await cdp.eval(kr.s, `[...new Set([...document.querySelectorAll('a[href*="/works/"]')].map((a) => (a.href.match(/^https:\\/\\/kakuyomu\\.jp\\/works\\/\\d+/) || [])[0]).filter(Boolean))].slice(0, 10)`);
    let done = 0, cheered = 0;
    for (const w of works) {
      if (done >= 2) break;
      await cdp.send('Page.navigate', { url: w }, kr.s); await sleep(5000);
      const ep = await cdp.eval(kr.s, `[...document.querySelectorAll('a[href*="/episodes/"]')].map((a) => a.href).find((h) => /\\/works\\/\\d+\\/episodes\\/\\d+$/.test(h)) || ''`);
      if (!ep) continue;
      const b0 = await sw.stats();
      await cdp.send('Page.navigate', { url: ep }, kr.s); await sleep(6000);
      await readThrough(cdp, kr.s, 30, 900);
      // 応援コメントの数（数字だけ読む）。数の要素が無ければ、ページの形が変わったので失敗にする
      const ccRaw = await cdp.eval(kr.s, `(() => { const e = document.querySelector('#episodeFooter-action-cheerCommentsButton-commentCount-count'); return e ? e.textContent.replace(/\\D/g, '') : null; })()`);
      const cc = ccRaw === null ? -1 : Number(ccRaw) || 0;
      if (cc > 0) { await cdp.eval(kr.s, `(document.querySelector('#episodeFooter-action-cheerCommentsButton') || { click() {} }).click(); 1`); await sleep(4000);
        await cdp.eval(kr.s, `(document.querySelector('.widget-cheerCommentList') || document.body).scrollIntoView({ block: 'start' }); 1`); await sleep(1500); await readThrough(cdp, kr.s, 6, 1200); }
      await sleep(3000);
      const c = await cdp.eval(kr.s, COUNT_KAKU), b1 = await sw.stats();
      const d = (k) => ((b1.sets[k] || 0) - (b0.sets[k] || 0));
      c.sentFic = d('fic'); c.sentSite = d('site'); c.pageReq = b1.pages - b0.pages; c.cheerCount = cc;
      const cheerOk = cc > 0 && c.cheers > 0 && c.cheersMarked > 0 && c.sentSite > 0;
      if (cheerOk) cheered++;
      delete c.marks;
      check(`本物のカクヨムの各話 ${done + 1}: 本文に印（作品の本文の組）。応援コメントに印（ふつうの組）。ページの種類は聞かない`,
        c.lines > 0 && c.marked > 0 && c.heads > 0 && c.sentFic > 0 && c.pageReq === 0 && c.genericInBody === 0 && cc >= 0 && (cc === 0 || cheerOk), c);
      done++;
    }
    check('本物のカクヨム: 各話のページを 2 つ確かめ、そのうち応援コメントのある話で、コメントに印が付いた', done === 2 && cheered >= 1, { done, cheered });
    const s = await sw.stats();
    console.log('偽の jev に届いた依頼:', JSON.stringify({ texts: s.n, pages: s.pages }));
  });
}

const bad = results.filter((r) => !r.ok);
console.log(bad.length ? `✖ ${bad.length} / ${results.length} が失敗` : `✔ ${results.length} 件すべて通過`);
process.exit(bad.length ? 1 : 0);
