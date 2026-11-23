// 手元の中継 (8787) に当てて、上限の働きを確かめる。先に `npm run mock` と `npm run dev` を動かす。
const B = 'http://127.0.0.1:8787';
const hdr = (id) => ({ 'content-type': 'application/json', origin: 'chrome-extension://abc', 'x-install-id': id });
const rid = () => [...crypto.getRandomValues(new Uint8Array(16))].map((x) => x.toString(16).padStart(2, '0')).join('');
const post = (id, text = 'こんにちは', h = hdr(id)) => fetch(B + '/v1/judge', { method: 'POST', headers: h, body: JSON.stringify({ text }) });
let bad = 0;
const ok = (c, m) => { console.log(c ? 'ok  ' : 'NG  ', m); if (!c) bad++; };

let r = await post(rid());
const j = await r.json();
ok(r.status === 200 && j.answers && j.answers.attack, '通る・TypeSafe の応答がそのまま返る');
ok(Number(r.headers.get('x-budget-left-usd')) < 0.3, '残りの予算が返る ' + r.headers.get('x-budget-left-usd'));
// 3.2.0 の依頼（/v2/judge）: 組の名前・話題・ページの種類。決まった組の外は断る
const v2 = (id, body) => fetch(B + '/v2/judge', { method: 'POST', headers: hdr(id), body: JSON.stringify(body) });
for (const set of ['site', 'nico', 'live', 'nicoj', 'livej', 'fic', 'ref', 'fan']) { const x = await v2(rid(), { kind: 'base', set, text: 'こんにちは' }); ok(x.status === 200, 'v2 の組 ' + set); }
ok((await v2(rid(), { kind: 'topic', text: 'こんにちは' })).status === 200, 'v2 の話題');
ok((await v2(rid(), { kind: 'page', url: 'https://example.org/', title: 't', first: 'f' })).status === 200, 'v2 のページの種類');
ok((await v2(rid(), { kind: 'base', set: 'zzz', text: 'a' })).status === 400, 'v2 の決まった組の外は断る');
ok((await v2(rid(), { kind: 'base', set: 'site', text: 'abc', nw: ['zzz'] })).status === 400, 'v2 の文に入っていない語は断る');

r = await fetch(B + '/v1/judge', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example', 'x-install-id': rid() }, body: '{"text":"a"}' });
ok(r.status === 403, '拡張機能以外の Origin は断る');
r = await post('xyz'); ok(r.status === 400, '不正な ID は断る');
r = await fetch(B + '/v1/judge', { method: 'POST', headers: hdr(rid()), body: '{"state":"a","questions":{}}' }); ok(r.status === 400, 'text の無い要求（任意の質問）は断る');

// 1 人の上限: 1 件あたり約 $0.00084 → $0.3 までは約 357 件
const id = rid(); let n = 0, last;
while (n < 500) { last = await post(id); if (last.status !== 200) break; n++; }
const lj = await last.json();
ok(last.status === 429 && lj.error === 'user_limit', `1 人の上限で止まる (${n} 件目まで通った, ${lj.error})`);
ok(n > 330 && n < 380, '件数が見込み (約 357) の範囲');

// 同じ IP から新しい ID を大量に作る
let blocked = null;
for (let i = 0; i < 15; i++) { const x = await post(rid()); if (x.status !== 200) { blocked = (await x.json()).error; break; } }
ok(blocked === 'ip_ids' || blocked === 'ip_limit', '同じ IP の新規 ID / 合計で止まる: ' + blocked);
process.exit(bad ? 1 : 0);
