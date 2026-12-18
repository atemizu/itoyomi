// Jev 対立フィルターの中継。拡張機能 → ここ → TypeSafe。
// 目的: 開発者が TypeSafe の利用料を負担する間、API キーを拡張機能に入れずに済ませ、1 人・1 回線・全体の 1 日の上限をかける。
// 受け取るのは、依頼の種類・組の名前・文（と攻撃とみなさない語、ページの種類なら URL・題・最初の文）だけ。質問文はここで組むので、
// 汎用の LLM 窓口としては使えない。本文・URL・題・語は保存もログ出力もしない。中身は core.js（テストは偽の Meter と偽の上流で動かす）。
import { DurableObject } from 'cloudflare:workers';
import Q from './questions.json';
import { handle } from './core.js';

// 1 つの DO が「ある ID の 1 日分」「ある IP の 1 日分」「全体の 1 日分」のどれかを数える。IP は日ごとに混ぜた値にして、生の IP は残さない。
export class Meter extends DurableObject {
  async check(kind, limitUsd, newId, maxIds, reserveUsd = 0) {
    const st = (await this.ctx.storage.get('s')) || { spent: 0, ids: [] };
    if (st.spent >= limitUsd - 1e-12) return { ok: false, reason: kind, spent: st.spent };
    let dirty = false;
    if (kind === 'ip' && newId && !st.ids.includes(newId)) {
      if (st.ids.length >= maxIds) return { ok: false, reason: 'ip_ids', spent: st.spent };
      st.ids.push(newId);
      dirty = true;
    }
    if (reserveUsd > 0) {
      st.spent += reserveUsd;
      dirty = true;
    }
    if (dirty) {
      await this.ctx.storage.put('s', st);
      if ((await this.ctx.storage.getAlarm()) == null) await this.ctx.storage.setAlarm(Date.now() + 36 * 3600e3);
    }
    return { ok: true, spent: st.spent };
  }
  async add(usd) {
    const st = (await this.ctx.storage.get('s')) || { spent: 0, ids: [] };
    st.spent = Math.max(0, st.spent + usd);
    await this.ctx.storage.put('s', st);
    if ((await this.ctx.storage.getAlarm()) == null) await this.ctx.storage.setAlarm(Date.now() + 36 * 3600e3);
  }
  async alarm() { await this.ctx.storage.deleteAll(); } // 前の日の分は残さない
}

export default {
  fetch: (req, env, ctx) => handle(req, env, ctx, Q),
};
