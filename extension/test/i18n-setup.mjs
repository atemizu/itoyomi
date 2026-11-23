// テストの最初に読む: chrome.i18n を、_locales/ja/messages.json を読む偽物で置く（日本語の画面の文で確かめるため）
import { readFileSync } from 'node:fs';
import '../defaults.js';
const ja = JSON.parse(readFileSync(new URL('../_locales/ja/messages.json', import.meta.url)));
globalThis.chrome = { ...(globalThis.chrome || {}), i18n: globalThis.jevI18nShim(ja, 'ja') };
