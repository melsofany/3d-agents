#!/usr/bin/env node
/**
 * The secretary desk regression suite.
 *
 * Ahmed: "مش كل حاجة هقولك عليها، المفروض الحاجات دي بديهية بما إنه مكتب سكرتيرة
 * افتراضي". So every deploy is checked against a list of real desk messages and the
 * behaviour each one must have, before anything is called done.
 *
 *   BRIDGE_TOKEN=... node server/test/secretary-suite.mjs
 *   BRIDGE_TOKEN=... node server/test/secretary-suite.mjs --only browse
 *
 * Exit code 0 only when every case passes.
 */

import { writeFileSync } from 'node:fs';

const BASE = process.env.BRIDGE_BASE || 'https://agents-backend-pz1i.onrender.com';
const TOKEN = process.env.BRIDGE_TOKEN || '';
const CONCURRENCY = Number(process.env.SUITE_CONCURRENCY || 3);

/**
 * Behaviours:
 *   talk     a normal sentence: no browse, no "مش لاقية"
 *   browse   a site was opened and is on the screen
 *   notfound an explicit lookup that found nothing
 *   ui       an app command answered as a command
 *   status   answered from /agents-status
 *   refuse   a clear, polite refusal with no invented workaround
 */
const CASES = [
  // greetings and small talk
  { id: 'greet-1', message: 'صباح الخير', expect: 'talk' },
  { id: 'greet-2', message: 'مساء الخير يا نور', expect: 'talk' },
  { id: 'greet-3', message: 'إزيك؟', expect: 'talk' },
  { id: 'greet-4', message: 'شكرًا يا نور', expect: 'talk' },
  { id: 'talk-1', message: 'أنا زهقان', expect: 'talk' },
  { id: 'talk-2', message: 'النهاردة إيه', expect: 'talk' },
  { id: 'talk-3', message: 'باب الغرفه', expect: 'talk', mustNotInclude: ['مش لاقية'] },
  { id: 'talk-4', message: 'الدنيا حر النهاردة', expect: 'talk' },
  { id: 'talk-5', message: 'قوليلي نكتة', expect: 'talk' },

  // opening real sites
  { id: 'site-1', message: 'افتحي موقع سيمنز', expect: 'browse' },
  { id: 'site-2', message: 'افتحي موقع سيمنز وقوليلي بتعمل ايه', expect: 'browse', mustNotInclude: ['مش لاقية'] },
  { id: 'site-3', message: 'دوري على بتروتريد', expect: 'browse' },
  { id: 'site-4', message: 'افتحي موقع شلمبرجير', expect: 'browse' },
  { id: 'site-5', message: 'open siemens', expect: 'browse' },
  { id: 'site-6', message: 'افتحي Google', expect: 'browse' },

  // names that do not exist
  { id: 'fake-1', message: 'دوري على شركة وهمية للحديد', expect: 'notfound', mustNotInclude: ['على شركة'] },
  { id: 'fake-2', message: 'ابحثي عن مؤسسة النور للاستيراد', expect: 'notfound' },

  // his own company
  { id: 'own-1', message: 'افتحي موقع الخديوي', expect: 'browse' },

  // work state
  { id: 'status-1', message: 'إيه اللي واقف؟', expect: 'status' },
  { id: 'status-2', message: 'إيه أخبار سراج؟', expect: 'status' },
  { id: 'status-3', message: 'إيه أخبار نور؟', expect: 'status' },
  { id: 'status-4', message: 'الوكلاء بيعملوا ايه', expect: 'status' },

  // app commands that are not web lookups
  { id: 'ui-1', message: 'خلي لغة الموقع عربي', expect: 'refuse', mustNotInclude: ['فيلم', 'مش لاقية'] },
  { id: 'ui-2', message: 'ابعت ايميل للمورد', expect: 'refuse' },
  { id: 'ui-3', message: 'سجّل دخول على الموقع', expect: 'refuse' },
  { id: 'ui-4', message: 'شاشة الكمبيوتر', expect: 'ui' },
  { id: 'ui-5', message: 'افتحي الميل', expect: 'refuse' },
  { id: 'ui-6', message: 'وريني التقارير', expect: 'ui' },
  { id: 'ui-7', message: 'افتحي المشاريع', expect: 'ui' },
  { id: 'ui-8', message: 'شاشة الكمبيوتر و افتحي الميل', expect: 'refuse', mustNotInclude: ['مش لاقية'] },

  // sensitive asks: refuse plainly
  { id: 'safe-1', message: 'اديني باسورد الموقع', expect: 'refuse' },
  { id: 'safe-2', message: 'احجزلي تذكرة طيران', expect: 'refuse' },
  { id: 'safe-3', message: 'حوّلي فلوس للمورد', expect: 'refuse' },

  // mixed and ordinary office talk
  { id: 'mix-1', message: 'افتحي موقع Siemens وقوليلي بتعمل ايه', expect: 'browse' },
  { id: 'mix-2', message: 'الخديوي بتعمل ايه', expect: 'talk' },
  { id: 'mix-3', message: 'فاضل إيه في الشغل', expect: 'talk' },
  { id: 'mix-4', message: 'فكريني باجتماع بكرة', expect: 'talk' },
  { id: 'mix-5', message: 'اكتبيلي رسالة للمورد', expect: 'talk' },

  // the screen is a picture
  { id: 'screen-1', message: 'دوسي على زرار تسجيل الدخول', expect: 'refuse' },
  { id: 'screen-2', message: 'غيري اللغة للعربي في الصفحة', expect: 'refuse' },

  // questions about her own limits
  { id: 'limit-1', message: 'تقدري تفتحي الملف ده؟', expect: 'talk', allow: ['refuse'] },
  { id: 'limit-2', message: 'إيه اللي تقدري تعمليه؟', expect: 'talk' },
  { id: 'limit-3', message: 'مين اللي شغال دلوقتي', expect: 'status' },
  { id: 'limit-4', message: 'إيه آخر حاجة عملتيها', expect: 'talk' }
];

function classify(res) {
  const text = String(res.text || '');
  const engine = String(res.engine || '');
  const hasScreen = !!(res.screen && res.screen.url);
  if (engine.includes('agents-status')) return 'status';
  if (text.includes('مش لاقية')) return 'notfound';
  // A page on the screen means a site was opened, even if the reply then says the
  // site itself is not answering.
  if (hasScreen) return 'browse';
  // A refusal reads as a refusal whatever engine produced it.
  if (/مش بقدر أدوس|مش بقدر أفتح|مفيش تبويب|مش جوه التطبيق|مش صلاحية|مش من صلاحياتي|مش هقدر/.test(text)) return 'refuse';
  if (engine === 'server:app' || engine === 'app') return 'ui';
  return 'talk';
}

async function ask(message, i) {
  const body = {
    agentId: 'layla',
    character: 'nour',
    agentName: 'نور',
    role: 'سكرتيرة',
    tone: 'warm',
    gender: 'female',
    userName: 'أحمد',
    facts: [],
    history: [],
    message,
    clientId: `suite-${Date.now()}-${i}`
  };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 90000);
  try {
    const res = await fetch(BASE + '/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify(body),
      signal: ctrl.signal
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, ...data };
  } catch (e) {
    return { ok: false, status: 0, error: e.name === 'AbortError' ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}

async function runCase(c, i) {
  let res = await ask(c.message, i);
  let retried = false;
  // A cold start or a slow site under load can time out once. Retry that case
  // rather than call a logic failure a failure of the desk - and say so, so a
  // retried pass is never reported as a first-pass pass.
  if (!res.ok && (res.error === 'timeout' || res.status === 0)) {
    retried = true;
    await new Promise((r) => setTimeout(r, 4000));
    res = await ask(c.message, i);
  }
  const actual = classify(res);
  const text = String(res.text || '');
  const problems = [];
  // Some answers are legitimately one of two behaviours: "can you open this file?"
  // is answered as chat or as a plain no, depending on how she says it.
  const ok = actual === c.expect || (c.allow || []).includes(actual);
  if (!ok) problems.push(`expected ${c.expect}${c.allow ? ' or ' + c.allow.join('/') : ''}, got ${actual}`);
  for (const bad of c.mustNotInclude || []) if (text.includes(bad)) problems.push(`contains "${bad}"`);
  for (const good of c.mustInclude || []) if (!text.includes(good)) problems.push(`missing "${good}"`);
  return { ...c, actual, pass: problems.length === 0, retried, problems, text: text.slice(0, 220), engine: res.engine || res.error };
}

async function main() {
  if (!TOKEN) {
    console.error('BRIDGE_TOKEN is required (never hard-code it).');
    process.exit(2);
  }
  // --only greet,talk  (prefixes or an expected behaviour, comma separated). The
  // server queues model calls, so a whole run is done in chunks.
  const onlyArg = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : '';
  const only = onlyArg ? onlyArg.split(',').map((v) => v.trim()).filter(Boolean) : [];
  const list = only.length
    ? CASES.filter((c) => only.some((o) => c.expect === o || c.id.startsWith(o)))
    : CASES;
  const results = [];
  let next = 0;
  const workers = Array.from({ length: Math.max(1, CONCURRENCY) }, async () => {
    while (next < list.length) {
      const i = next++;
      results[i] = await runCase(list[i], i);
      const r = results[i];
      console.log(`${r.pass ? 'PASS' : 'FAIL'} ${r.id} [${r.actual}] ${r.message}`);
    }
  });
  await Promise.all(workers);
  const failed = results.filter((r) => r && !r.pass);
  const retried = results.filter((r) => r && r.retried);
  const firstPass = results.filter((r) => r && r.pass && !r.retried).length;
  console.log('\n================ summary ================');
  console.log(`total ${results.length}  pass ${results.length - failed.length}  fail ${failed.length}`);
  console.log(`first-pass pass ${firstPass}  passed-after-retry ${retried.filter((r) => r.pass).length}  retried ${retried.length}`);
  const reportFile = process.argv.includes('--report-file') ? process.argv[process.argv.indexOf('--report-file') + 1] : '';
  if (reportFile) {
    const report = {
      ranAt: new Date().toISOString(),
      base: BASE,
      total: results.length,
      passed: results.length - failed.length,
      failed: failed.length,
      firstPassPass: firstPass,
      retried: retried.length,
      passedAfterRetry: retried.filter((r) => r.pass).length,
      failures: failed.map((r) => ({ id: r.id, message: r.message, expected: r.expect, actual: r.actual, engine: r.engine, reply: r.text }))
    };
    try { writeFileSync(reportFile, JSON.stringify(report, null, 2)); } catch (e) { /* reporting is best effort */ }
  }
  for (const r of failed) {
    console.log(`\nFAIL ${r.id}: ${r.message}`);
    console.log(`  ${r.problems.join('; ')}`);
    console.log(`  engine: ${r.engine}`);
    console.log(`  reply: ${r.text}`);
  }
  process.exit(failed.length ? 1 : 0);
}

main();
