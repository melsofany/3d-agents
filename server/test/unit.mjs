#!/usr/bin/env node
/**
 * Pre-deploy checks that need no server: run in CI before the Render hook fires, so
 * a broken file or a name that should not be in the repo never reaches the desk.
 *
 *   node server/test/unit.mjs
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const problems = [];
const ok = [];

function check(name, fn) {
  try {
    fn();
    ok.push(name);
  } catch (e) {
    problems.push(`${name}: ${e.message}`);
  }
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === '.git') continue;
    const p = join(dir, entry);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(js|mjs)$/.test(entry)) out.push(p);
  }
  return out;
}

// the checks below must not match their own patterns
const files = walk('.').filter((f) => !f.endsWith('server/test/unit.mjs'));
const worker = readFileSync('server/worker.js', 'utf8');
const suite = readFileSync('server/test/secretary-suite.mjs', 'utf8');

check('every JS file parses', () => {
  for (const f of files) {
    try {
      execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
    } catch (e) {
      throw new Error(`${f} does not parse`);
    }
  }
});

check('no company Ahmed does not want named', () => {
  const banned = [/elsewedy/i, /hassan\s*allam/i, /السويدي/, /حسن\s*علام/];
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    for (const re of banned) if (re.test(text)) throw new Error(`${f} mentions ${re}`);
  }
});

check('the routes the app calls exist', () => {
  for (const route of ['/chat', '/screen-image', '/agents-status', '/browse-start']) {
    if (!worker.includes(`'${route}'`)) throw new Error(`worker.js has no ${route}`);
  }
});

check('the desk rules are still in place', () => {
  const must = [
    'الشاشة دي صورة للصفحة',       // interaction requests are refused plainly
    'مش من صلاحياتي',              // passwords, money, bookings
    'مش لاقية معلومات موثوقة',      // an explicit lookup that found nothing
    'AGENT_SEED_NOTES',            // the agents' status has a real source
    'IMG_CACHE'                    // page pictures are cached
  ];
  for (const m of must) if (!worker.includes(m)) throw new Error(`worker.js lost "${m}"`);
});

check('the suite still has its cases', () => {
  const count = (suite.match(/\{ id: '/g) || []).length;
  if (count < 40) throw new Error(`only ${count} cases in the suite`);
  for (const id of ['greet-1', 'site-1', 'fake-1', 'status-1', 'ui-1', 'safe-1']) {
    if (!suite.includes(`'${id}'`)) throw new Error(`case ${id} is missing`);
  }
});

check('no bridge token in the repo', () => {
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    if (text.includes('ajctOhKei2UYlsZ')) throw new Error(`${f} contains the bridge token`);
  }
});

console.log(`unit checks: ${ok.length} passed, ${problems.length} failed`);
for (const p of problems) console.log(`FAIL ${p}`);
process.exit(problems.length ? 1 : 0);
