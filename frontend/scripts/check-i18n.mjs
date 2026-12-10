import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const localesDir = path.resolve(__dirname, '../src/i18n/locales');

function loadJson(file) {
  return JSON.parse(fs.readFileSync(path.join(localesDir, file), 'utf8'));
}

function collectKeys(obj, prefix = '') {
  const keys = [];
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (Array.isArray(v)) {
      if (v.length === 0) {
        keys.push({ key: full, empty: true });
      } else {
        v.forEach((item, idx) => {
          if (typeof item === 'string') {
            keys.push({ key: `${full}[${idx}]`, empty: item.trim() === '' });
          }
        });
      }
    } else if (v && typeof v === 'object') {
      keys.push(...collectKeys(v, full));
    } else {
      keys.push({ key: full, empty: typeof v !== 'string' || v.trim() === '' });
    }
  }
  return keys;
}

const en = loadJson('en.json');
const enKeys = collectKeys(en);
let hasError = false;

for (const target of ['si.json', 'ta.json']) {
  const data = loadJson(target);
  const targetMap = new Map(collectKeys(data).map((item) => [item.key, item.empty]));
  const missing = enKeys.filter((item) => !targetMap.has(item.key)).map((item) => item.key);
  const empty = enKeys.filter((item) => targetMap.get(item.key) === true).map((item) => item.key);

  if (missing.length > 0 || empty.length > 0) {
    hasError = true;
    console.error(`[i18n:check] ${target} failed:`);
    if (missing.length > 0) {
      console.error(`  Missing keys (${missing.length}):`, missing.join(', '));
    }
    if (empty.length > 0) {
      console.error(`  Empty values (${empty.length}):`, empty.join(', '));
    }
  } else {
    console.log(`[i18n:check] ${target}: OK (${enKeys.length} keys verified)`);
  }
}

if (hasError) {
  process.exit(1);
}
