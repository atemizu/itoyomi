// 拡張機能（extension/jev.js・defaults.js）から、中継が持つ問いの写し src/questions.json を作る。打ち直さない。
// 写すもの: 3.1.0 までの { text } の依頼で聞く今の 3 問（q2）、3.2.0 の基本の 8 組・話題の 7 問（t6）・ページの種類の 5 問（p2）、
// 攻撃とみなさない語の注の文（語を差し込む前の 2 つの形）。指紋が決まった値（PIN）と違えば、書かずに止める。
// `npm run deploy` は、先にこれとテストを走らせる（どちらかが失敗したら deploy しない）。
import { writeFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import '../../extension/defaults.js';
const J = await import('../../extension/jev.js');

export const PIN = {
  q2: 'f51b7dda6f24f0c1',
  site: '00bd15258ccaec0a', nico: '7b08f3caae148b95', live: '01b4fc8f748c6d13', nicoj: '7b08f3caae148b95', livej: '01b4fc8f748c6d13',
  fic: '4a668896773a0c9a', ref: 'e68155faea00035c', fan: '0565cc4e496f1556',
  t6: 'ce65b31f970023a6', page: 'ac1761791b211bc2', gate: 'ff57e66b42b0c653',
};
export const fp = (o) => createHash('sha256').update(JSON.stringify(o)).digest('hex').slice(0, 16);
// 注の文: 語の所を印にして作り、中継が語を差し込む（印は引用符ごと置き換える）
const SLOT1 = '@@W1@@', SLOT2 = '@@W2@@';
export function build() {
  const note = globalThis.jevNotAttackNote;
  const out = {
    QUESTION_VERSION: J.QUESTION_VERSION, MAX_TEXT: J.MAX_TEXT, QUESTIONS: J.QUESTIONS,
    SETS: J.QUESTIONS_BY_KIND, TOPIC_VERSION: J.TOPIC_VERSION, TOPICS: J.TOPIC_QUESTIONS, PAGE_VERSION: J.PAGE_VERSION, PAGE: J.PAGE_QUESTIONS,
    GATE_VERSION: J.GATE_VERSION, GATE: J.GATE_CONFIG,
    NOTE: { one: note([SLOT1]), many: note([SLOT1, SLOT2]), slotOne: `"${SLOT1}"`, slotMany: `"${SLOT1}", "${SLOT2}"` },
    NOTATTACK: globalThis.JEV_NOTATTACK, // 語の数と長さの上限（拡張機能と同じ）
  };
  const got = { q2: fp(out.QUESTIONS), t6: fp(out.TOPICS), page: fp(out.PAGE), gate: fp(out.GATE), ...Object.fromEntries(Object.entries(out.SETS).map(([k, v]) => [k, fp(v)])) };
  const bad = Object.keys(PIN).filter((k) => got[k] !== PIN[k]).concat(Object.keys(got).filter((k) => !(k in PIN)));
  return { out, got, bad };
}
// 直接走らせたときだけ書く（テストは build() だけを使う）。道に空白や日本語があっても、また別名の道でも見分ける
const isMain = !!process.argv[1] && (() => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) {
  const { out, got, bad } = build();
  if (bad.length) { console.error('問いの指紋が決まった値と違うので、questions.json を書きません:', bad.map((k) => `${k} ${got[k]} ≠ ${PIN[k]}`).join(', ')); process.exit(1); }
  writeFileSync(new URL('../src/questions.json', import.meta.url), JSON.stringify(out, null, 1) + '\n');
  console.log('questions.json を更新しました', out.QUESTION_VERSION, Object.keys(out.SETS).join('・'), out.TOPIC_VERSION, out.PAGE_VERSION);
}
