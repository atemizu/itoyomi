// どのページでも使える「文のかたまり」の検出と、要素を足さない目隠し。
// findBlocks: 文字のノードから一番近いブロック要素へ上がり、段落の集まりは 1 つの投稿にまとめる。
// hide/unhide: 属性と（必要なときだけ）数個のインライン style で隠す。ノードは足さない。
// 見た目の規則は content.css と下の CSS で同じもの（CSS はシャドウ DOM の中に入れるためだけに使う。content.css の方は、動いている文書の印 :root[data-jevon] の下に限ってある）。
// content.js より先に読み込まれ、同じ隔離ワールドの jevGeneric として使われる。
var jevGeneric = (() => {
  const set = (s) => new Set(s.split(' '));
  const SKIP_TAGS = set('script style noscript template pre textarea input select option datalist button label legend nav footer svg math canvas video audio iframe object embed head title time dialog menu summary rt rp th');
  const SKIP_SEL = [
    '[contenteditable]:not([contenteditable="false"])', '[aria-hidden="true"]', '[hidden]', '[inert]',
    '[role="navigation"]', '[role="banner"]', '[role="contentinfo"]', '[role="search"]', '[role="menu"]', '[role="menubar"]',
    '[role="menuitem"]', '[role="toolbar"]', '[role="tablist"]', '[role="tab"]', '[role="button"]', '[role="textbox"]',
    '[role="combobox"]', '[role="listbox"]', '[role="option"]', '[role="tooltip"]', '[role="dialog"]', '[role="alertdialog"]',
    '[role="status"]', '[role="timer"]', '[role="switch"]', '[role="checkbox"]', '[role="radio"]', '[role="tree"]', '[role="complementary"]',
    '.CodeMirror', '.cm-editor', '.monaco-editor', '.ace_editor', '.ProseMirror', '.ql-editor', '.hljs', '.highlight', '.blob-code', '[data-lexical-editor]', '[data-slate-editor]',
    '.reflist', '.references', '.mw-references-wrap', '[role="doc-endnotes"]', '[role="doc-bibliography"]', '[role="note"]', '.hatnote',
    '.sr-only', '.visually-hidden', '.screen-reader-text',
  ].join(',');
  const CHROME_RE = /(?:^|[\s_-])(?:nav|navbar|navigation|menu|breadcrumbs?|sidebar|footer|toolbar|cookies?|consent|pagination|pager|share|social|advert|sponsored)(?:$|[\s_-])/i;
  // footer 以外の画面部品の語（はてなブログのように footer の中にコメント欄があるページで、footer だけを条件付きで通すために分ける）
  const CHROME_NO_FOOTER = /(?:^|[\s_-])(?:nav|navbar|navigation|menu|breadcrumbs?|sidebar|toolbar|cookies?|consent|pagination|pager|share|social|advert|sponsored)(?:$|[\s_-])/i;
  const FOOTER_RE = /(?:^|[\s_-])footer(?:$|[\s_-])/i;
  // 足切りに当たったかたまりに全文のミュートを当てないもの（content.js の keepIf の手前）: 見出し・表のセル、札・ボタンらしい名前の要素、長すぎる本文のかたまり
  const MUTE_NOT = set('h1 h2 h3 h4 h5 h6 td dt figcaption caption'); // dd は掲示板の本文に使われるので入れない
  const LABEL_RE = /(?:^|[\s_-])(?:tags?|labels?|badges?|genres?|categor(?:y|ies)|chips?|pills?|btn|buttons?|stamps?)(?:$|[\s_-])/i;
  const MUTE_FULL_MAX = 10000;
  const URLISH = /^(?:https?:\/\/\S+|[^\s/]+\.[^\s/]+\/\S*)$/i; // 文字が URL らしいリンク（http で始まるか、空白が無く . と / を含む）
  const INLINE = set('code kbd samp a span b i em strong u s small sub sup mark font abbr cite q bdi bdo var wbr img ruby del ins big tt dfn data');
  const FAST_INLINE = set('code kbd samp b i em strong u s small sub sup mark font abbr cite q bdi bdo var wbr ruby del ins big tt dfn');
  const FAST_BLOCK = set('p li td h1 h2 h3 h4 h5 h6 blockquote dd dt figcaption caption body html');
  const PROSE_BLOCK = set('p blockquote h1 h2 h3 h4 h5 h6 li');
  const PROSE_CHILD = new Set([...INLINE, ...set('p br blockquote ul ol hr h1 h2 h3 h4 h5 h6 pre code picture figure')]);
  const STOP = set('body html main table tbody thead tr ul ol dl');
  const NO_LIST_PARENT = set('li dd dt');
  const NEVER_UNIT = set('body html main');
  const STRICT = set('td dt figcaption caption');
  const CJK = /[぀-ヿ㐀-鿿가-힯ｦ-ﾟ]/; // 半角カナ（ｦ-ﾟ）も。content.js の CJK と同じ範囲
  const NONWS = /\S/;
  // 短い暴言（「ぶん殴るぞ！！」= 5 字、"fuck you" = 7 字 2 語）も判定に回す。これより短いもの（2〜3 字）は、
  // 画面の部品の名前（「ホーム」「検索」）がほとんどなので拾わない。見出し・リンクだけの文は係数 f でさらに厳しくする。
  const longEnough = (letters, words, cjk, f, opt) =>
    (cjk ? letters >= opt.minCJK * f : letters >= opt.minLatin * f && words >= opt.minWords + (f > 1 ? 1 : 0));
  const OPT = { maxUnit: 1500, maxUnitDirect: 3000, hardMax: 3000, repeatMin: 4, repeatMaxLen: 60, maxText: 3000, minCJK: 4, minLatin: 7, minWords: 2, minChars: 4, strictFactor: 2.5, linkTitles: true, classHeuristic: true, checkVisible: true };

  const blockCache = new WeakMap();
  function isBlock(e) {
    const ln = e.localName;
    if (FAST_INLINE.has(ln)) return false;
    if (FAST_BLOCK.has(ln)) return true;
    let r = blockCache.get(e);
    if (r === undefined) {
      const d = getComputedStyle(e).display;
      // inline-block div etc. = a box (cards, columns). inline-block span / a = a badge inside a sentence.
      r = d === 'inline' || d === 'contents' || d.startsWith('ruby') ? false : d.startsWith('inline-') ? !INLINE.has(ln) : true;
      blockCache.set(e, r);
    }
    return r;
  }
  const up = (e) => e.parentElement || (e.parentNode && e.parentNode.host) || null;
  function blockOf(e) {
    while (e && !isBlock(e)) e = up(e);
    return e;
  }
  function skipEl(n, opt) {
    const ln0 = n.localName;
    if (SKIP_TAGS.has(ln0)) return true;
    if ((ln0 === 'header' || ln0 === 'aside') && !n.closest('article,main,[role="main"]')) return true;
    if (n.attributes.length === 0 || ln0 === 'body' || ln0 === 'html') return false; // body のクラス名でページ全体を捨てない
    if (n.matches(SKIP_SEL)) return true;
    if (opt.classHeuristic) {
      const c = n.getAttribute('class'), id = n.id;
      if ((c && c.length < 200 && CHROME_RE.test(c)) || (id && CHROME_RE.test(id))) return true;
    }
    return false;
  }
  // footer タグまたは class/id の footer 語「だけ」で skipEl に当たる要素か（nav・hidden・aria-hidden 等も付いていれば false）
  function isFooterSkip(n, opt) {
    const ln = n.localName;
    if (ln === 'body' || ln === 'html') return false;
    if (ln !== 'footer' && SKIP_TAGS.has(ln)) return false;
    if ((ln === 'header' || ln === 'aside') && !n.closest('article,main,[role="main"]')) return false;
    if (n.attributes.length && n.matches(SKIP_SEL)) return false;
    const c = opt.classHeuristic ? n.getAttribute('class') : null;
    const id = opt.classHeuristic ? n.id : '';
    if (opt.classHeuristic && ((c && c.length < 200 && CHROME_NO_FOOTER.test(c)) || (id && CHROME_NO_FOOTER.test(id)))) return false;
    return ln === 'footer' || (opt.classHeuristic && ((!!c && c.length < 200 && FOOTER_RE.test(c)) || (!!id && FOOTER_RE.test(id))));
  }
  function isProse(p, opt, lenCache) {
    if (!p || STOP.has(p.localName) || p.matches('[role="main"], [itemprop="articleBody"]')) return false; // 記事の本文まるごとを 1 件にしない
    let ev = false, direct = 0, paras = 0;
    for (let c = p.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 1) {
        const ln = c.localName;
        if (!PROSE_CHILD.has(ln)) return false;
        if (ln === 'p' || ln === 'br') ev = true;
        if (ln === 'p' && ++paras > 8) return false;
      } else if (c.nodeType === 3) {
        const l = c.data.trim().length;
        if (l) { ev = true; direct += l; }
      }
    }
    if (!ev) return false;
    let len = lenCache.get(p);
    if (len === undefined) { len = p.textContent.length; lenCache.set(p, len); }
    return len <= (direct >= 8 ? opt.maxUnitDirect : opt.maxUnit);
  }
  function promote(b, opt, lenCache) {
    for (let i = 0; i < 3; i++) {
      let p = b.parentElement;
      if (!p) break;
      if (b.localName === 'li' && (p.localName === 'ul' || p.localName === 'ol')) {
        p = p.parentElement; // a list inside a body joins the body; nested lists (threads) do not
        if (!p || NO_LIST_PARENT.has(p.localName)) break;
      }
      if (!(PROSE_BLOCK.has(b.localName) || i > 0) || !isProse(p, opt, lenCache)) break;
      b = p;
    }
    return b;
  }

  // URL や検索結果のパンくず URL（https://example.com › path）だけの文か。
  // 前は 1 つの正規表現 /^https?:\/\/\S+(?:\s*[›>»\/]\s*\S+)*$/i で確かめていたが、\S+ が区切りの / も含むので、
  // / の多い URL のあとに文が続くと切り方を総当たりして固まった（指数時間）。同じ式を、取りうる状態を持ち回って 1 字ずつ確かめる（文の長さに比例）。
  // 状態: S = 語の中（ここで終われば一致）/ B = 語のあとの空白（次は区切りだけ）/ P = 区切りの直後（空白か、次の語）
  const URL_HEAD = /^https?:\/\//i, URL_SEP = '›>»/';
  function urlOnly(text) {
    const h = URL_HEAD.exec(text);
    if (!h) return false;
    let S = false, B = false, P = false;
    for (let i = h[0].length; i < text.length; i++) {
      const c = text[i], sp = /\s/.test(c), sep = URL_SEP.includes(c);
      const first = i === h[0].length;
      const s2 = !sp && (first || S || P), b2 = sp && (S || B), p2 = (sep && (S || B)) || (sp && P);
      S = s2; B = b2; P = p2;
      if (!S && !B && !P) return false;
    }
    return S;
  }

  // 要素かその祖先に、走査で飛ばす条件（aria-hidden・inert・hidden・メニューのクラスなど）があるか。
  // ダイアログを開いているあいだなど、一時的に飛ばされた範囲の要素を「もうかたまりでない」と見なして目隠しを外さないために、content.js が使う
  function skippedUp(el) {
    let inCom = false;
    for (let e = el; e; e = up(e)) {
      if (e.nodeType !== 1) continue;
      if (!inCom && commentMark(e)) inCom = true;
      if (skipEl(e, OPT) && !(inCom && isFooterSkip(e, OPT))) return true;
    }
    return false;
  }

  const seen = new Map(), boiler = new Set();

  // findBlocks(root) -> [{ el, text }]   root: Element | Document | ShadowRoot (default document.body)
  function findBlocks(root, options) {
    const opt = Object.assign({}, OPT, options);
    root = root || document.body;
    if (root.nodeType === 9) root = root.body;
    if (!root) return [];
    const blocks = new Map();
    const parentBlock = new Map();
    const lenCache = new Map();
    const startEl = root.nodeType === 1 ? root : root.host;
    let startInCom = false, startFooter = false;
    for (let e = startEl; e; e = up(e)) {
      if (e.nodeType === 1 && !startInCom && commentMark(e)) startInCom = true;
      if (skipEl(e, opt)) {
        if (isFooterSkip(e, opt)) { if (!startInCom) startFooter = true; continue; }
        return [];
      }
    }
    function rec(el) {
      let b = parentBlock.get(el);
      if (b === undefined) { b = blockOf(el); parentBlock.set(el, b); }
      if (!b) return null;
      let r = blocks.get(b);
      if (!r) { r = { el: b, parts: [], n: 0, links: new Map() }; blocks.set(b, r); }
      return r;
    }
    // 空白と改行の書き込み先: その要素のブロックの記録（直の字を持たない親でも、ブロックを求めて引く。記録がまだ無ければ足さない = 先頭の空白は増えない）
    function cur(el) {
      let b = parentBlock.get(el);
      if (b === undefined) { b = blockOf(el); parentBlock.set(el, b); }
      return b ? blocks.get(b) : undefined;
    }
    function walk(parent, link) {
      const pel = parent.nodeType === 1 ? parent : parent.host;
      for (let n = parent.firstChild; n; n = n.nextSibling) {
        const t = n.nodeType;
        if (t === 3) {
          const d = n.data;
          if (!NONWS.test(d)) { if (d.length) { const r0 = cur(pel); if (r0) r0.parts.push(' '); } continue; }
          const r = rec(pel);
          if (!r) continue;
          const s = d.replace(/\s+/g, ' ');
          r.parts.push(s); r.n += s.length;
          if (link) r.links.set(link, (r.links.get(link) || 0) + s.length);
        } else if (t === 1) {
          const ln = n.localName;
          if (ln === 'br') { const r0 = cur(pel); if (r0) r0.parts.push('\n'); continue; }
          if (skipEl(n, opt)) {
            if (isFooterSkip(n, opt)) walkFooterComments(n, link);
            continue;
          }
          const l2 = link || (ln === 'a' ? n : null);
          // In the extension, replace n.shadowRoot with (chrome.dom?.openOrClosedShadowRoot?.(n) || n.shadowRoot) to also reach closed roots (not tested).
          if (n.shadowRoot) { if (opt.onShadow) opt.onShadow(n.shadowRoot); walk(n.shadowRoot, l2); }
          walk(n, l2);
        }
      }
    }
    // footer の中にあるコメント欄（はてなブログの footer.entry-footer > .comment-box 等）だけ拾う。footer 内の著作権表示やシェア欄は拾わない
    function walkFooterComments(parent, link) {
      for (let n = parent.firstElementChild; n; n = n.nextElementSibling) {
        if (skipEl(n, opt)) {
          if (isFooterSkip(n, opt)) walkFooterComments(n, link);
          continue;
        }
        const l2 = link || (n.localName === 'a' ? n : null);
        if (commentMark(n)) {
          if (n.shadowRoot) { if (opt.onShadow) opt.onShadow(n.shadowRoot); walk(n.shadowRoot, l2); }
          walk(n, l2);
          continue;
        }
        if (n.shadowRoot) { if (opt.onShadow) opt.onShadow(n.shadowRoot); walkFooterComments(n.shadowRoot, l2); }
        walkFooterComments(n, l2);
      }
    }
    let link = null;
    for (let e = startEl; e; e = up(e)) if (e.localName === 'a') link = e;
    if (startFooter) {
      if (root.shadowRoot) walkFooterComments(root.shadowRoot, link);
      walkFooterComments(root, link);
    } else {
      if (root.shadowRoot) walk(root.shadowRoot, link);
      walk(root, link);
    }

    const units = new Map();
    for (const r of blocks.values()) {
      if (r.n === 0) continue;
      const u = promote(r.el, opt, lenCache);
      let g = units.get(u);
      if (!g) { g = { el: u, texts: [], n: 0, link: 0, top: 0, links: 0, url: 0 }; units.set(u, g); }
      g.texts.push(r.parts.join('')); g.n += r.n;
      for (const [a, c] of r.links) { g.link += c; g.links++; if (c > g.top) g.top = c; if (URLISH.test((a.textContent || '').trim())) g.url += c; } // url = 文字が URL らしいリンクの字数（見出しの印にだけ使う）
    }
    const out = [];
    // 足切り（短すぎ・長すぎ・字が少ない・字がまばら）に当たったかたまりは捨てる。ただし投稿らしいかたまりで、opt.keepIf（content.js のミュートの語の照合）が切る前の全文に当たれば、
    // 文を空にして全文を full に入れて返す（判定には回さず、ミュートだけ当てる）。3,000 字で切ったかたまりも、切る前の全文を full に入れる。
    // 投稿らしくないもの（見出し・表のセル・札やボタンらしい名前の要素・MUTE_FULL_MAX 字を超える本文のかたまり・ほぼリンクだけの短いかたまり＝カテゴリやタグの一覧）は、今までどおり足切りで落とす。
    // どの足切り（字数・字の少なさ・字のまばらさ）に当たった場合も同じ（1 回目の照合だけでなく 2 回目も）
    const keep = opt.keepIf;
    const postLike = (g) => !MUTE_NOT.has(g.el.localName) && g.n <= MUTE_FULL_MAX && !LABEL_RE.test(`${g.el.getAttribute('class') || ''} ${g.el.id || ''}`);
    for (const g of units.values()) {
      if (NEVER_UNIT.has(g.el.localName)) continue;
      let cut = g.n < opt.minChars || g.n > opt.hardMax;
      const pl = !!keep && postLike(g);
      if (cut && !pl) continue;
      // 空白をまとめる: 先に空白の並びを 1 つにしてから改行のまわりを詰める（前の 1 つの式 /[ \t]*\n[ \t\n]*/ は、空白だけの文字ノードの多いかたまりで長さの 2 乗の時間になった。走査が作る文の字では結果は同じ）
      let text = g.texts.join('\n').replace(/[ \t]+/g, ' ').replace(/ ?\n[ \n]*/g, '\n').trim();
      // URL や検索結果のパンくず URL（https://example.com › path）だけの行は判定対象外
      if (urlOnly(text)) continue;
      const nt = text.normalize('NFKC'); // 字を数える前に NFKC（半角カナの濁音は全角の 1 字に、単独の半角の濁点・半濁点は結合文字になって数えない）
      const letters = nt.replace(/[^\p{L}]/gu, '').length;
      const cjk = CJK.test(nt);
      const words = cjk ? 99 : text.split(/\s+/).length;
      const ld = g.link / g.n;
      let f = STRICT.has(g.el.localName) ? opt.strictFactor : 1;
      if (ld >= 0.9) {
        // almost all link text: keep only when one long link dominates (headline / feed title)
        if (!opt.linkTitles || g.top / g.n < 0.6) continue;
        f = Math.max(f, 1.6);
      } else if (ld >= 0.6 && g.links >= 3) continue;
      const inCom = f === 1 && inComment(g.el);
      const shortLatinOk = !cjk && /^(?:kys|die|fag|jew|nig|jap)$/i.test(nt.replace(/[^\p{L}]/gu, ''));
      if (inCom ? !(cjk ? letters >= 2 : letters >= 4 || shortLatinOk) : !longEnough(letters, words, cjk, f, opt)) cut = true;
      if (letters / nt.replace(/\s/g, '').replace(/(\p{M})\p{M}+/gu, '$1').replace(/([^\p{L}\p{N}\p{M}]\p{M}?)\1+/gu, '$1').replace(/(\p{N})\1{7,}/gu, '$1').length < 0.5) cut = true; // 水増しで足切りに当てさせない: 結合文字の連続・同じ記号（異体字セレクタ付きの絵文字も）の連続・8 字以上の同じ数字の並びは 1 字に詰めて数える。短い数字や値段（3000・2000000）は詰めない（R5-29）
      if (cut && !(pl && ld < 0.9 && keep(text))) continue;
      // 自分で display:none にした要素は「見えない」扱いにしない（外しては隠し直す、の往復を防ぐ）
      if (opt.checkVisible && g.el.getAttribute('data-jevh') !== 'remove') {
        if (g.el.checkVisibility && !g.el.checkVisibility({ visibilityProperty: true })) { if (opt.onHidden) opt.onHidden(g.el); continue; }
        if (!g.el.hasAttribute('data-jevh')) { const rc = g.el.getBoundingClientRect(); if (rc.width <= 1 || rc.height <= 1) { if (opt.onHidden) opt.onHidden(g.el); continue; } } // 読み上げ専用の隠し文字
      }
      // head = 見出しだけの行（h1〜h6 か、ほぼ 1 本のリンクの文字だけのかたまり）。判定基準の変更（案 1）で、しきい値を上げて見る（content.js → jevVerdict）。
      // 文字が URL らしいリンク（自動でリンクにした生の URL など）は数えない（「こいつマジで死ねばいい https://…」のような短い本文＋長い URL を見出しにしない）
      const head = /^h[1-6]$/.test(g.el.localName) || (g.n > g.url && (g.link - g.url) / (g.n - g.url) >= 0.9);
      if (cut) out.push({ el: g.el, text: '', full: text, head });
      else if (text.length > opt.maxText) out.push({ el: g.el, text: text.slice(0, opt.maxText), full: text, head });
      else out.push({ el: g.el, text, head });
    }
    // short digit-bearing templates repeated on the page ("222 名無しさん", "Latest comment: 11 months ago") = UI boilerplate
    if (!opt.repeatMin) return out;
    const keyOf = (t) => (t.replace(/\s+/g, '').length < opt.repeatMaxLen ? t.replace(/[\d\s]+/g, '') || null : null); // 長さは空白を除いて数える
    for (const u of out) {
      const k = keyOf(u.text);
      if (!k || boiler.has(k)) continue;
      let a = seen.get(k);
      if (!a) seen.set(k, a = []);
      if (a.includes(u.el)) continue;
      a.push(u.el);
      if (a.length >= opt.repeatMin) {
        const live = a.filter((e) => e.isConnected);
        if (live.length >= opt.repeatMin) { boiler.add(k); seen.delete(k); } else seen.set(k, live);
      }
    }
    return out.filter((u) => { const k = keyOf(u.text); return !k || !boiler.has(k); });
  }

  // ---- hiding (no nodes inserted; attributes + at most a few inline style properties) ----
  const CSS = `
[data-jevh="remove"] { display: none !important; }
[data-jevh="collapse"] { font-size: 0 !important; line-height: 0 !important; letter-spacing: 0 !important; word-spacing: 0 !important; text-indent: 0 !important; min-height: 0 !important; cursor: pointer !important; }
[data-jevh="collapse"] > :not([data-jevk]) { display: none !important; }
[data-jevh="collapse"] > [data-jevk] { font-size: var(--jev-fs, 1rem) !important; line-height: var(--jev-lh, normal) !important; letter-spacing: normal !important; word-spacing: normal !important; cursor: auto !important; }
[data-jevh="collapse"]::before { all: initial !important; content: attr(data-jevh-label) !important; display: block !important; box-sizing: border-box !important; contain: inline-size !important; flex: 1 1 0% !important; -webkit-box-flex: 1 !important; min-width: 0 !important; grid-column: 1 / -1 !important; padding: 6px 10px !important; font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Hiragino Sans", sans-serif !important; color: rgb(113, 118, 123) !important; white-space: nowrap !important; overflow: hidden !important; text-overflow: ellipsis !important; cursor: pointer !important; }
[data-jevh="collapse"]:hover::before { color: rgb(29, 155, 240) !important; }
[data-jevh="collapse"]:focus-visible::before { color: rgb(29, 155, 240) !important; outline: 2px solid rgb(29, 155, 240) !important; outline-offset: -2px !important; border-radius: 4px !important; }
[data-jevh="collapse"]::after, [data-jevh="collapse"]::marker { content: none !important; }
[data-jevh="collapse"]::first-letter, [data-jevh="collapse"]::first-line { all: unset !important; }
[data-jevh="collapse"][data-jevc]::before { padding: 2px 10px !important; font-size: 11px !important; }
`;
  let sheet = null, on = false;
  // 動いている文書でだけ規則を入れておく（content.js の syncMark。止まったら空にする。ページの content.css は documentElement の印で同じことをしている）
  function setOn(v) { on = !!v; if (sheet) sheet.replaceSync(on ? CSS : ''); }
  function installCss(rootNode) { // document or ShadowRoot
    if (!sheet) { sheet = new CSSStyleSheet(); sheet.replaceSync(on ? CSS : ''); }
    if (!rootNode.adoptedStyleSheets.includes(sheet)) rootNode.adoptedStyleSheets = [...rootNode.adoptedStyleSheets, sheet];
  }
  const FREEZE = ['margin-left', 'margin-right', 'padding-left', 'padding-right', 'width'];
  function clearKeep(el) {
    for (const c of el.children) {
      if (!c.hasAttribute('data-jevk')) continue;
      c.removeAttribute('data-jevk'); c.style.removeProperty('--jev-fs'); c.style.removeProperty('--jev-lh');
      if (c.getAttribute('style') === '') c.removeAttribute('style');
    }
  }
  const savedStyle = new WeakMap(); // 要素 -> ページが元々インラインで持っていた値
  const savedA11y = new WeakMap(); // たたんだ要素のキーボード操作用に付けた属性の、元の値（tabindex・role・aria-label・aria-expanded）
  const A11Y_ATTRS = ['tabindex', 'role', 'aria-label', 'aria-expanded'];
  function restoreA11y(el) {
    const sv = savedA11y.get(el);
    if (!sv) return;
    for (const a of A11Y_ATTRS) { if (sv[a] === null) el.removeAttribute(a); else el.setAttribute(a, sv[a]); }
    savedA11y.delete(el);
  }
  function unfreeze(el) {
    const s = el.getAttribute('data-jevs');
    if (!s) return;
    const sv = savedStyle.get(el) || {};
    for (const p of s.split(' ')) { if (sv[p] && sv[p][0]) el.style.setProperty(p, sv[p][0], sv[p][1]); else el.style.removeProperty(p); }
    savedStyle.delete(el);
    el.removeAttribute('data-jevs');
    if (el.getAttribute('style') === '') el.removeAttribute('style');
  }
  function hasNested(el) {
    for (const c of el.children) {
      if (SKIP_TAGS.has(c.localName) || FAST_INLINE.has(c.localName) || c.localName === 'br') continue;
      if (findBlocks(c, { checkVisible: false, repeatMin: 0 }).some((u) => u.el !== el && c.contains(u.el) && u.el.getAttribute('data-jevh') !== 'remove')) return true;
    }
    return false;
  }
  function hide(el, label, mode, keepNested = true) {
    clearKeep(el); unfreeze(el); restoreA11y(el); el.removeAttribute('data-jevh');
    const collapse = mode !== 'remove';
    if (collapse && keepNested) {
      // children that contain OTHER units (nested replies) stay visible; give them their pre-hide font size
      for (const c of el.children) {
        if (SKIP_TAGS.has(c.localName) || FAST_INLINE.has(c.localName) || c.localName === 'br') continue;
        if (!findBlocks(c, { checkVisible: false, repeatMin: 0 }).some((u) => u.el !== el && c.contains(u.el))) continue;
        const cs = getComputedStyle(c);
        c.style.setProperty('--jev-fs', cs.fontSize); c.style.setProperty('--jev-lh', cs.lineHeight);
        c.setAttribute('data-jevk', '');
      }
    }
    { // シャドウ DOM の中にはページの content.css が届かないので、同じ規則を入れる（「非表示」の display:none も要る）
      const rn = el.getRootNode();
      if (rn instanceof ShadowRoot) { try { installCss(rn); } catch {} }
    }
    const cs0 = collapse ? getComputedStyle(el) : null;
    const before = collapse ? FREEZE.map((p) => cs0.getPropertyValue(p)) : null;
    el.setAttribute('data-jevh-label', label);
    el.setAttribute('data-jevh', collapse ? 'collapse' : 'remove');
    if (collapse) {
      // キーボードでフォーカスして Enter / Space で開けるようにする（元の属性値は savedA11y に控えて unhide で戻す）
      const svA = {};
      for (const a of A11Y_ATTRS) svA[a] = el.getAttribute(a);
      savedA11y.set(el, svA);
      if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '0');
      if (!el.hasAttribute('role')) el.setAttribute('role', 'button');
      el.setAttribute('aria-label', label);
      el.setAttribute('aria-expanded', 'false');
      // font-size:0 zeroes em-based indentation and lets shrink-to-fit boxes (td, flex item) collapse: pin what changed, in px
      const cs1 = getComputedStyle(el); const done = []; const sv = {};
      const pin = (p, v) => { sv[p] = [el.style.getPropertyValue(p), el.style.getPropertyPriority(p)]; el.style.setProperty(p, v, 'important'); done.push(p); };
      FREEZE.forEach((p, i) => {
        if (cs1.getPropertyValue(p) === before[i]) return;
        pin(p, before[i]);
        if (p === 'width') pin('min-width', before[i]);
      });
      if (done.length) savedStyle.set(el, sv);
      if (done.length) el.setAttribute('data-jevs', done.join(' '));
    }
  }
  function unhide(el) {
    el.removeAttribute('data-jevh'); el.removeAttribute('data-jevh-label'); clearKeep(el); unfreeze(el); restoreA11y(el);
  }

  // ---- incremental: onUnits(units, rescannedRoots, ms) ----
  function watch(onUnits, options) {
    const opt = Object.assign({}, OPT, options);
    const pending = new Set(), attrs = new Set(); const roots = new WeakSet(), classWatched = new WeakSet(); let timer = null;
    const mo = new MutationObserver((recs) => {
      if (opt.onCheck && !opt.onCheck()) { mo.disconnect(); moClass.disconnect(); clearTimeout(timer); return; }
      for (const r of recs) {
        if (r.type === 'characterData') pending.add(r.target);
        else if (r.type === 'attributes') {
          // H-29: ページ側が data-jevh を消したときだけコールバックで隠し直す（自分が付けた記録は捨てる）
          if (r.attributeName === 'data-jevh') {
            if (!r.target.hasAttribute('data-jevh') && opt.onUnhidden) opt.onUnhidden(r.target);
          } else {
            attrs.add(r.target); // 開いた・見えるようになった（下の ATTRS）
          }
        }
        else for (const n of r.addedNodes) if (n.nodeType === 1 || n.nodeType === 3) pending.add(n);
      }
      if ((pending.size || attrs.size) && !timer) timer = setTimeout(flush, opt.debounce || 300);
    });
    // class の付け替えだけで開く折りたたみ（「コメントを表示」など）を拾うため、見えなかったかたまりの祖先に限って class を見張る（body・html は除く・subtree なし）
    const moClass = new MutationObserver((recs) => {
      if (opt.onCheck && !opt.onCheck()) { mo.disconnect(); moClass.disconnect(); clearTimeout(timer); return; }
      for (const r of recs) if (r.type === 'attributes') attrs.add(r.target);
      if ((pending.size || attrs.size) && !timer) timer = setTimeout(flush, opt.debounce || 300);
    });
    const watchHidden = (el) => {
      for (let e = el; e && e.nodeType === 1; e = up(e)) {
        if (e.localName === 'body' || e.localName === 'html') break;
        if (classWatched.has(e)) break;
        classWatched.add(e);
        moClass.observe(e, { attributes: true, attributeFilter: ['class'] });
      }
    };
    // 子ノードの増減も字の書き換えも無く、属性だけで見えるようになる文（details の open、hidden の付け外し、aria-hidden・inert の付け外し）も走査し直す。
    const ATTRS = ['hidden', 'open', 'aria-hidden', 'inert', 'data-jevh'];
    const observe = (rn) => { if (roots.has(rn)) return; roots.add(rn); mo.observe(rn, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS }); };
    opt.onShadow = observe;
    opt.onHidden = watchHidden;
    function flush() {
      timer = null;
      const lenCache = new Map(); const tops = new Set();
      const full = pending.size > 300;
      if (!full) for (const n of pending) {
        if (!n.isConnected) continue;
        const el = n.nodeType === 1 ? n : (n.parentElement || (n.parentNode && n.parentNode.host));
        if (!el) continue;
        const b = n.nodeType === 1 && isBlock(n) ? n : blockOf(el);
        if (b) tops.add(n.nodeType === 1 && b === n ? (PROSE_BLOCK.has(n.localName) ? promote(n, opt, lenCache) : n) : promote(b, opt, lenCache));
      }
      pending.clear();
      // 属性の変わった要素: 最寄りのブロックが body・html・main（かたまりにならない）なら、根をその要素にする（その要素の直の字は body のかたまりで、どのみち捨てる）
      if (!full) for (const t of attrs) {
        if (!t.isConnected) continue;
        const b = isBlock(t) ? t : blockOf(t);
        if (b) tops.add(NEVER_UNIT.has(b.localName) && b !== t ? t : b === t ? (PROSE_BLOCK.has(t.localName) ? promote(t, opt, lenCache) : t) : promote(b, opt, lenCache));
      }
      attrs.clear();
      const list = full ? [document.body] : [...tops].filter((t) => { for (let p = up(t); p; p = up(p)) if (tops.has(p)) return false; return true; });
      const t0 = performance.now(); let out = [];
      for (const t of list) out = out.concat(findBlocks(t, opt));
      onUnits(out, list, performance.now() - t0);
    }
    observe(document.documentElement);
    const t0 = performance.now();
    const first = findBlocks(document.body, opt);
    onUnits(first, [document.body], performance.now() - t0);
    return { stop() { mo.disconnect(); moClass.disconnect(); clearTimeout(timer); }, flush };
  }

  // 打ちかけの文の写し（プレビュー）か: かたまりの文の先頭（字と数字だけで 40 字）が、どれかの入力欄の今の値に入っている。
  // 時間では切らない。欄が空になった（出した・消した）か、欄がページから消えたら、写しも送ってよい
  const lettersOf = (s) => String(s || '').replace(/[^\p{L}\p{N}]/gu, '');
  function draftHit(text, values) {
    const l = lettersOf(text);
    if (l.length < 6) return false;
    const head = l.slice(0, 40);
    for (const v of values) if (v && v.includes(head)) return true;
    return false;
  }

  // ---- コメント欄らしい場所（P-1 の直し。ユーザー承認済み） ----
  // 対応サイトでないページで、ページの種類が「掲示板・コメント欄・SNS」でないとき、content.js はこの中のかたまりだけを送る（記事の本文・見出し・画面の部品は送らない）。
  // 控えめに見分ける（本文を拾わない側に倒す）: 祖先（body・html・main を除く）の id・class・aria-label の語、microdata（itemprop="comment"・schema.org の Comment／Answer／Review）、
  // role="comment"、その入れ物の見出し（最初のほうの子か直前の h2〜h4）が「コメント」「3件のコメント」「Comments (12)」などだけのもの。
  // 語は区切られた語として見る（camelCase も区切る）。本文の入れ物の語（entry・article・post・content・body など）は入れない。「recommend」「commentary」は語として当たらない
  // P-1R（査読の直し）: res（Google の検索結果の入れ物 div#res に当たる）・response(s)（Swagger の responses-wrapper、Wikipedia の見出しの id）は語から外した
  const COMMENT_WORDS = set('comment comments reply replies discussion disqus review reviews answer answers thread');
  const COMMENT_HEAD = /^(?:[\d,]+\s*件の)?(?:コメント|返信|回答|レビュー|クチコミ|口コミ|ディスカッション)(?:一覧)?(?:\s*[(（]\s*[\d,]+\s*[)）])?$|^(?:[\d,]+\s+)?(?:comments?|replies|responses|reviews|answers|discussion)(?:\s*\(\s*[\d,]+\s*\))?$/i;
  // aria-label はラベルの全体で見る（「【レビュー】〇〇を使ってみた」のような記事の題の aria-label をコメント欄にしない。P-1R）
  const COMMENT_LABEL = /^(?:[\d,]+\s*件の)?(?:コメント|返信|回答|レビュー|クチコミ|口コミ)(?:欄|一覧)?(?:\s*[(（]\s*[\d,]+\s*[)）])?$|^(?:[\d,]+\s+)?(?:comments?|replies|reviews|answers)(?:\s+(?:section|list))?(?:\s*\(\s*[\d,]+\s*\))?$/i;
  const COMMENT_TYPE = /schema\.org\/(?:Comment|Answer|Review)\b/i;
  // 分類のクラス（WordPress の post_class・Ghost の post_class: category-reviews・tag-review・type-review・format-…）は語として見ない（P-1R）
  const TAXO = /^(?:category|tag|type|format|post-format|status|term|topic|genre)[-_]/i;
  // 記事の本文の入れ物。これ自身か、ページの h1・本文の印を中に持つ要素はコメント欄にしない（コメント欄は記事の題・本文を含まない。P-1R）
  const BODY_SELF = '[itemprop="articleBody"], .entry-content, .article-body, .article-content, .entry-body';
  const BODY_IN = 'h1, [itemprop="articleBody"], .entry-content';
  const wordsOf = (s) => String(s || '').slice(0, 300).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/);
  const headText = (h) => (h.textContent || '').replace(/\s+/g, ' ').trim();
  const isCommentHead = (h) => !!h && /^h[2-4]$/.test(h.localName) && COMMENT_HEAD.test(headText(h));
  const slugOf = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
  function classWords(a) {
    const cls = String(a.getAttribute('class') || '').slice(0, 400).split(/\s+/).filter(Boolean);
    const types = new Set(cls.filter((c) => /^type-/i.test(c)).map((c) => c.slice(5).toLowerCase())); // type-review があるときの裸の投稿タイプ名 review も見ない
    const out = [];
    for (const c of cls) if (!TAXO.test(c) && !types.has(c.toLowerCase())) out.push(...wordsOf(c));
    return out;
  }
  function idWords(a) {
    const id = a.id;
    if (!id || /^h[1-6]$/.test(a.localName)) return []; // 見出しの要素そのものの id（Wikipedia の h3#Critical_response など）は見ない
    if (/^(section|div)$/.test(a.localName)) { // 見出しから作った節の id（Sphinx・Pandoc・Quarto・R Markdown）は見ない
      let h = a.firstElementChild;
      for (let i = 0; h && i < 3 && !/^h[1-6]$/.test(h.localName); i++) h = h.nextElementSibling;
      if (h && /^h[1-6]$/.test(h.localName) && slugOf(headText(h)) === slugOf(id)) return [];
    }
    return wordsOf(id);
  }
  // 覚えは走査の回ごと（content.js が送る番・走査・状態の見直しの頭で resetMarks を呼ぶ）。前は文書が続くあいだ消えず、あとから見出しが入る・入れ物を使い回すページで取り違えた（P-1R）
  let markCache = new WeakMap();
  const resetMarks = () => { markCache = new WeakMap(); };
  function commentMark(a) { // この要素そのものが、コメント欄の入れ物か
    let r = markCache.get(a);
    if (r !== undefined) return r;
    r = false;
    // 目印は入れ物（ブロックの要素）だけで見る。リンク・span など（記事の頭の「3440コメント」のリンク、「コメントする」のボタンらしいリンク）は入れ物にしない（実際の Qiita で確かめた）
    if (INLINE.has(a.localName)) { markCache.set(a, r); return r; }
    if (a.attributes.length) {
      for (const w of [...classWords(a), ...idWords(a)]) if (COMMENT_WORDS.has(w)) { r = true; break; }
      const al = a.getAttribute('aria-label');
      if (!r && al && COMMENT_LABEL.test(al.replace(/\s+/g, ' ').trim())) r = true;
      if (!r && (a.getAttribute('itemprop') === 'comment' || a.getAttribute('role') === 'comment')) r = true;
      const it = a.getAttribute('itemtype') || '';
      if (!r && COMMENT_TYPE.test(it)) {
        if (/Answer\b/.test(it)) r = !a.closest('[itemtype*="FAQPage"]'); // FAQ の答え（サイト自身の文）は当てない
        else if (/Review\b/.test(it)) r = a.getAttribute('itemprop') === 'review' || !!(a.parentElement && a.parentElement.closest('[itemscope]')); // 入れ子でない一番上の Review は編集部のレビュー記事
        else r = true;
      }
    }
    if (!r && /^(section|div|aside|ol|ul)$/.test(a.localName)) {
      let c = a.firstElementChild;
      for (let i = 0; c && i < 3 && !r; i++, c = c.nextElementSibling) if (isCommentHead(c)) r = true;
      if (!r && isCommentHead(a.previousElementSibling)) r = true;
    }
    if (r && (a.matches(BODY_SELF) || a.querySelector(BODY_IN))) r = false;
    markCache.set(a, r);
    return r;
  }
  // コメントの入力欄（WordPress の #respond・form#commentform など。ログイン中の人の名前「〇〇 としてログイン中」が出る）の中は送らない（P-1R）
  const isForm = (a) => a.localName === 'form' || a.id === 'respond' || (!!a.classList && (a.classList.contains('comment-respond') || a.classList.contains('comment-form') || a.classList.contains('comment-reply-title')));
  function inComment(el) {
    if (isCommentHead(el)) return false; // 「3件のコメント」の見出しそのものは送らない
    for (let a = el; a && a.nodeType === 1 && !NEVER_UNIT.has(a.localName); a = up(a)) {
      if (isForm(a)) return false;
      if (commentMark(a)) return true;
    }
    return false;
  }

  return { findBlocks, watch, hide, unhide, hasNested, installCss, setOn, CSS, longEnough, OPT, draftHit, lettersOf, skippedUp, inComment, resetMarks };
})();