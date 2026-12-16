// شاشة مواعيد الوكلاء — على نفس الجسر.
//
// Serving it from the bridge keeps it same-origin with /bridge/schedule, so the
// only thing the device stores is the bridge token it already has: typed once,
// kept in localStorage, never in a link.

const PAGE = `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>مواعيد الوكلاء</title>
<meta name="theme-color" content="#0f1115">
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 16px 14px 40px; background: #0f1115; color: #e8eaf0;
         font-family: system-ui, -apple-system, "Segoe UI", Tahoma, sans-serif; line-height: 1.6; }
  h1 { font-size: 1.25rem; margin: 4px 0 2px; }
  .sub { color: #9aa3b2; font-size: .85rem; margin: 0 0 16px; }
  .card { background: #171a21; border: 1px solid #232734; border-radius: 16px; padding: 14px; margin-bottom: 12px; }
  .head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 10px; }
  .name { font-weight: 700; font-size: 1.05rem; }
  .role { color: #9aa3b2; font-size: .78rem; }
  .pill { font-size: .72rem; padding: 3px 9px; border-radius: 999px; white-space: nowrap; }
  .on { background: #12351f; color: #4ade80; border: 1px solid #1d5c34; }
  .off { background: #2a1c1c; color: #f59e9e; border: 1px solid #5a2a2a; }
  .days { display: flex; flex-wrap: wrap; gap: 6px; margin: 8px 0 12px; }
  .day { border: 1px solid #2c3242; background: #11141a; color: #cdd3de; border-radius: 10px;
         padding: 8px 11px; font-size: .85rem; cursor: pointer; }
  .day[aria-pressed="true"] { background: #1d3a5f; border-color: #2f6ea8; color: #dbeafe; }
  .times { display: flex; gap: 10px; margin-bottom: 12px; }
  .times label { font-size: .78rem; color: #9aa3b2; display: block; margin-bottom: 4px; }
  input[type=time] { background: #11141a; color: #e8eaf0; border: 1px solid #2c3242; border-radius: 10px;
                     padding: 9px 10px; font-size: 1rem; width: 132px; }
  .row { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; }
  .toggle { display: flex; align-items: center; gap: 8px; font-size: .9rem; }
  .toggle input { width: 20px; height: 20px; }
  button.save { width: 100%; border: 0; border-radius: 12px; padding: 13px; font-size: 1rem; font-weight: 700;
                background: #2563eb; color: #fff; }
  button.save:disabled { background: #334155; color: #94a3b8; }
  .toast { position: fixed; inset-inline: 14px; bottom: 18px; background: #14532d; color: #dcfce7;
           border: 1px solid #1d7a41; border-radius: 12px; padding: 10px 14px; font-size: .9rem;
           opacity: 0; transition: .2s; pointer-events: none; }
  .toast.show { opacity: 1; }
  .toast.err { background: #4c1d1d; border-color: #7f1d1d; color: #fee2e2; }
  .token { background: #171a21; border: 1px solid #232734; border-radius: 16px; padding: 14px; margin-bottom: 14px; }
  .token input { width: 100%; background: #11141a; color: #e8eaf0; border: 1px solid #2c3242;
                 border-radius: 10px; padding: 11px; font-size: .95rem; margin: 8px 0; }
  .hint { color: #9aa3b2; font-size: .78rem; margin: 0; }
  .dim { opacity: .45; pointer-events: none; }
</style>
</head>
<body>
  <h1>مواعيد الوكلاء</h1>
  <p class="sub">غيّر أيام وساعات عمل أي وكيل، واضغط حفظ. التغيير بيسري على الجسر فورًا.</p>

  <div class="token" id="tokenBox" hidden>
    <div class="name">مفتاح الجسر</div>
    <p class="hint">أول مرة بس: الصق مفتاح الجسر هنا، وهيتحفظ على الجهاز ده ومش هيتطلب تاني.</p>
    <input id="tokenInput" type="password" autocomplete="off" placeholder="BRIDGE_TOKEN">
    <button class="save" id="tokenSave">حفظ المفتاح</button>
  </div>

  <div id="list"></div>
  <div class="toast" id="toast"></div>

<script>
(function () {
  var DAYS = [['sun','الأحد'],['mon','الاثنين'],['tue','الثلاثاء'],['wed','الأربعاء'],['thu','الخميس'],['fri','الجمعة'],['sat','السبت']];
  var KEY = 'instinct.bridgeToken';
  var list = document.getElementById('list');
  var toast = document.getElementById('toast');
  var tokenBox = document.getElementById('tokenBox');
  var flashTimer = 0;

  function token() { try { return localStorage.getItem(KEY) || ''; } catch (e) { return ''; } }
  function setToken(v) { try { localStorage.setItem(KEY, v); } catch (e) {} }
  function flash(msg, bad) {
    toast.textContent = msg;
    toast.className = 'toast show' + (bad ? ' err' : '');
    clearTimeout(flashTimer);
    flashTimer = setTimeout(function () { toast.className = 'toast'; }, 2600);
  }
  function call(path, options) {
    options = options || {};
    var t = token();
    if (!t) return Promise.reject(new Error('token_missing'));
    return fetch(path, {
      method: options.method || 'GET',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + t },
      body: options.body
    }).then(function (r) {
      return r.text().then(function (text) {
        var body = {};
        try { body = text ? JSON.parse(text) : {}; } catch (e) { body = {}; }
        if (!r.ok) throw new Error(body.error || ('http_' + r.status));
        return body;
      });
    });
  }
  function schedOf(entry) {
    var s = entry.schedule || {};
    return {
      days: (s.days && s.days.length ? s.days : (entry.window && entry.window.days) || []),
      from: s.from || (entry.window && entry.window.from) || '00:00',
      to: s.to || (entry.window && entry.window.to) || '24:00',
      always: !!(s.always || entry.always)
    };
  }
  function card(entry) {
    var s = schedOf(entry);
    var el = document.createElement('section');
    el.className = 'card';

    var head = document.createElement('div');
    head.className = 'head';
    var title = document.createElement('div');
    var nm = document.createElement('div'); nm.className = 'name'; nm.textContent = entry.name || entry.character;
    var rl = document.createElement('div'); rl.className = 'role'; rl.textContent = entry.character;
    title.appendChild(nm); title.appendChild(rl);
    var connected = entry.connected !== false;
    var pill = document.createElement('span');
    pill.className = 'pill ' + (connected ? (entry.onDuty ? 'on' : 'off') : 'off');
    pill.textContent = connected ? (entry.onDuty ? 'في وقت العمل' : 'خارج وقت العمل') : 'مش موصول';
    head.appendChild(title); head.appendChild(pill);

    var days = document.createElement('div'); days.className = 'days';
    DAYS.forEach(function (pair) {
      var chip = document.createElement('button');
      chip.type = 'button'; chip.className = 'day'; chip.textContent = pair[1];
      chip.setAttribute('aria-pressed', String(s.days.indexOf(pair[0]) >= 0));
      chip.onclick = function () {
        chip.setAttribute('aria-pressed', chip.getAttribute('aria-pressed') === 'true' ? 'false' : 'true');
      };
      days.appendChild(chip);
    });

    var times = document.createElement('div'); times.className = 'times';
    var fw = document.createElement('div'); fw.innerHTML = '<label>من</label>';
    var fi = document.createElement('input'); fi.type = 'time'; fi.value = s.from === '24:00' ? '00:00' : s.from;
    fw.appendChild(fi);
    var tw = document.createElement('div'); tw.innerHTML = '<label>إلى</label>';
    var ti = document.createElement('input'); ti.type = 'time'; ti.value = s.to === '24:00' ? '23:59' : s.to;
    tw.appendChild(ti);
    times.appendChild(fw); times.appendChild(tw);

    var row = document.createElement('div'); row.className = 'row';
    var lab = document.createElement('label'); lab.className = 'toggle';
    var al = document.createElement('input'); al.type = 'checkbox'; al.checked = s.always;
    lab.appendChild(al);
    lab.appendChild(document.createTextNode(' ٢٤ ساعة (دايمًا شغال)'));
    row.appendChild(lab);

    var save = document.createElement('button');
    save.className = 'save'; save.type = 'button'; save.textContent = 'حفظ';

    function dim(on) {
      times.className = 'times' + (on ? ' dim' : '');
      days.className = 'days' + (on ? ' dim' : '');
    }
    dim(al.checked);
    al.onchange = function () { dim(al.checked); };

    save.onclick = function () {
      save.disabled = true; save.textContent = 'بيتحفظ…';
      var picked = [];
      Array.prototype.forEach.call(days.querySelectorAll('.day'), function (chip) {
        if (chip.getAttribute('aria-pressed') === 'true') picked.push(chip.textContent);
      });
      var pickedKeys = [];
      DAYS.forEach(function (pair, i) {
        var chip = days.querySelectorAll('.day')[i];
        if (chip.getAttribute('aria-pressed') === 'true') pickedKeys.push(pair[0]);
      });
      var body = al.checked
        ? { character: entry.character, always: true }
        : { character: entry.character, days: pickedKeys, from: fi.value || '00:00', to: ti.value || '24:00', always: false };
      call('/bridge/schedule', { method: 'PUT', body: JSON.stringify(body) }).then(function (saved) {
        if (connected) {
          pill.className = 'pill ' + (saved.onDuty ? 'on' : 'off');
          pill.textContent = saved.onDuty ? 'في وقت العمل' : 'خارج وقت العمل';
        }
        flash('اتحفظ — ' + (entry.name || entry.character));
      }).catch(function (error) {
        flash('مش اتحفظ: ' + (error.message === 'token_missing' ? 'المفتاح ناقص' : error.message), true);
      }).then(function () {
        save.disabled = false; save.textContent = 'حفظ';
      });
    };

    el.appendChild(head); el.appendChild(days); el.appendChild(times); el.appendChild(row); el.appendChild(save);
    return el;
  }
  function load() {
    list.innerHTML = '<p class="sub">بيحمّل…</p>';
    call('/bridge/schedule').then(function (data) {
      var entries = data.duty || data.characters || [];
      list.innerHTML = '';
      if (!entries.length) list.innerHTML = '<p class="sub">مفيش وكلاء.</p>';
      entries.forEach(function (entry) { list.appendChild(card(entry)); });
    }).catch(function (error) {
      if (error.message === 'token_missing') {
        tokenBox.hidden = false;
        list.innerHTML = '<p class="sub">محتاج مفتاح الجسر الأول.</p>';
        return;
      }
      list.innerHTML = '';
      flash('مش قادر أقرأ المواعيد: ' + error.message, true);
    });
  }
  document.getElementById('tokenSave').onclick = function () {
    var v = document.getElementById('tokenInput').value.trim();
    if (!v) return;
    setToken(v);
    tokenBox.hidden = true;
    load();
  };
  if (!token()) tokenBox.hidden = false;
  load();
})();
</script>
</body>
</html>`;

export function settingsPage(env) {
  return new Response(PAGE, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || '*'
    }
  });
}
