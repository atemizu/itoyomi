// ニコニコ動画のページ側（MAIN ワールド）で動く。拡張機能の API は使えないので、content.js と postMessage でやり取りする。
// 1. コメント取得 (nvcomment の threads) の応答を「読むだけ」。応答そのものは触らずに返すので、読み込みは遅れも壊れもしない。
// 2. content.js から届いた「隠す本文」の集合に当たるコメントは、canvas に描く段で描かない。
(() => {
  if (window.top !== window) return;
  const isLive = location.hostname === 'live.nicovideo.jp';
  const THREADS = /nvcomment\.nicovideo\.jp\/v1\/threads(\?|$)/;
  let blocked = new Set();
  let last = null;

  const post = () => { if (last) window.postMessage({ jev: 'comments', items: last }, location.origin); };

  window.addEventListener('message', (e) => {
    if (e.source !== window || e.origin !== location.origin || !e.data) return;
    if (e.data.jev === 'hello') post(); // content.js が後から起きたとき用に、直近のコメントを渡し直す
    if (e.data.jev === 'blockset' && Array.isArray(e.data.texts)) {
      const s = new Set();
      for (const t of e.data.texts) {
        if (typeof t !== 'string') continue;
        s.add(t);
        const tr = t.trim();
        if (tr) s.add(tr);
        // 複数行のコメントは行ごとに描かれるらしい。短い行は別の無関係なコメントと同じ文になりやすいので足さない
        for (const line of t.split('\n')) if (line.replace(/[^\p{L}\p{N}]/gu, '').length >= 6) s.add(line);
      }
      if (Array.isArray(e.data.lines)) {
        for (const l of e.data.lines) if (typeof l === 'string' && l) s.add(l);
      }
      blocked = s;
    }
  });

  // オフスクリーン canvas に事前レンダリングして毎フレーム drawImage で流す方式にも対応するため、描画テキストを WeakMap で追跡する
  const canvasTexts = new WeakMap();
  const isOffscreen = (c) => !c || !c.isConnected || (typeof OffscreenCanvas !== 'undefined' && c instanceof OffscreenCanvas);
  const isBlockedText = (text) => blocked.size > 0 && typeof text === 'string' && (blocked.has(text) || blocked.has(text.trim()));

  const hookCtx = (proto) => {
    if (!proto) return;
    for (const m of ['fillText', 'strokeText']) {
      const orig = proto[m];
      if (typeof orig !== 'function') continue;
      proto[m] = function (text) {
        if (typeof text === 'string') {
          const off = isOffscreen(this.canvas);
          if (off && this.canvas) {
            let set = canvasTexts.get(this.canvas);
            if (!set) { set = new Set(); canvasTexts.set(this.canvas, set); }
            if (set.size < 200) {
              set.add(text);
              const tr = text.trim();
              if (tr) set.add(tr);
            }
          }
          if ((isLive || off) && isBlockedText(text)) return;
        }
        return orig.apply(this, arguments);
      };
    }
    const origClear = proto.clearRect;
    if (typeof origClear === 'function') {
      proto.clearRect = function () {
        if (this.canvas) canvasTexts.delete(this.canvas);
        return origClear.apply(this, arguments);
      };
    }
  };

  hookCtx(CanvasRenderingContext2D.prototype);
  if (typeof OffscreenCanvasRenderingContext2D !== 'undefined') {
    hookCtx(OffscreenCanvasRenderingContext2D.prototype);
  }

  const origDrawImage = CanvasRenderingContext2D.prototype.drawImage;
  if (typeof origDrawImage === 'function') {
    CanvasRenderingContext2D.prototype.drawImage = function (img) {
      if (blocked.size && img && typeof img === 'object') {
        const set = canvasTexts.get(img);
        if (set) {
          for (const t of set) if (blocked.has(t)) return;
        }
      }
      return origDrawImage.apply(this, arguments);
    };
  }

  const origFetch = window.fetch;
  window.fetch = function (input) {
    const p = origFetch.apply(this, arguments);
    try {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      if (THREADS.test(url)) {
        p.then((r) => {
          if (!r.ok) return;
          r.clone().json().then((j) => {
            const items = [];
            for (const t of (j && j.data && j.data.threads) || []) {
              for (const c of t.comments || []) if (c && typeof c.body === 'string') items.push({ body: c.body, vposMs: c.vposMs });
            }
            last = items;
            post();
          }).catch(() => {});
        }).catch(() => {});
      }
    } catch {}
    return p;
  };
})();
