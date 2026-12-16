import { json, sleep } from './http.js';

const devices = new Map();
const commands = new Map();
const results = new Map();
const leases = new Map();
const PAIRING_TTL = 5 * 60 * 1000;
const ALLOWED = new Set(['device_status','launch_app','tap_text','tap_id','input_text','scroll','back','home','tap']);

function randomToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function bearer(request) {
  const value = request.headers.get('authorization') || '';
  return value.toLowerCase().startsWith('bearer ') ? value.slice(7).trim() : '';
}
function deviceFor(request, deviceId) {
  const row = devices.get(deviceId);
  return row && row.token === bearer(request) ? row : null;
}
function cleanCommand(body, deviceId) {
  const action = String(body.action || '');
  if (!ALLOWED.has(action)) throw new Error('action_not_allowed');
  const command = { commandId: 'cmd-' + randomToken().slice(0, 20), deviceId, action, timeoutMs: Math.max(1000, Math.min(Number(body.timeoutMs) || 10000, 30000)), createdAt: Date.now() };
  if (action === 'launch_app') command.packageName = String(body.packageName || '').slice(0, 180);
  if (action === 'tap_text') command.text = String(body.text || '').slice(0, 160);
  if (action === 'tap_id') command.resourceId = String(body.resourceId || '').slice(0, 220);
  if (action === 'input_text') command.text = String(body.text || '').slice(0, 2000);
  if (action === 'scroll') command.direction = String(body.direction || 'down');
  if (action === 'tap') { command.x = Number(body.x); command.y = Number(body.y); }
  return command;
}

export async function handleDevice(request, url, env) {
  const path = url.pathname;
  const method = request.method;

  if (path === '/device/pair' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const configured = String(env.DEVICE_PAIRING_CODE || '');
    if (!configured || String(body.pairingCode || '') !== configured) return json({ error: 'invalid_pairing_code' }, 401, env);
    const deviceId = 'phone-' + randomToken().slice(0, 12);
    const token = randomToken();
    devices.set(deviceId, { deviceId, token, name: String(body.deviceName || 'Android').slice(0, 80), pairedAt: Date.now(), lastSeenAt: 0 });
    return json({ deviceId, deviceToken: token }, 200, env);
  }

  const deviceId = String(url.searchParams.get('deviceId') || '');
  if (path === '/device/inbox' || path === '/device/heartbeat' || path === '/device/result') {
    const body = method === 'POST' ? await request.clone().json().catch(() => ({})) : {};
    const id = String(body.deviceId || deviceId);
    const device = deviceFor(request, id);
    if (!device) return json({ error: 'device_unauthorized' }, 401, env);
    device.lastSeenAt = Date.now();

    if (path === '/device/heartbeat' && method === 'POST') return json({ ok: true, deviceId: id, serverTime: Date.now() }, 200, env);

    if (path === '/device/inbox' && method === 'GET') {
      const deadline = Date.now() + 25000;
      let pending = [];
      while (Date.now() < deadline && !pending.length) {
        pending = [...commands.values()].filter((c) => c.deviceId === id && !results.has(c.commandId) && (!leases.has(c.commandId) || leases.get(c.commandId) < Date.now())).slice(0, 5);
        if (!pending.length) await sleep(700);
      }
      for (const c of pending) leases.set(c.commandId, Date.now() + 60000);
      return json({ deviceId: id, commands: pending }, 200, env);
    }

    if (path === '/device/result' && method === 'POST') {
      const commandId = String(body.commandId || '');
      const command = commands.get(commandId);
      if (!command || command.deviceId !== id) return json({ error: 'unknown_command' }, 404, env);
      if (!results.has(commandId)) results.set(commandId, { commandId, deviceId: id, ok: !!body.ok, result: body.result || null, error: body.error || null, completedAt: Date.now() });
      leases.delete(commandId);
      return json({ ok: true }, 200, env);
    }
  }

  const admin = bearer(request) && bearer(request) === String(env.BRIDGE_TOKEN || '');
  if (!admin) return json({ error: 'unauthorized' }, 401, env);

  if (path === '/device/command' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const id = String(body.deviceId || '');
    if (!devices.has(id)) return json({ error: 'unknown_device' }, 404, env);
    try {
      const command = cleanCommand(body, id);
      commands.set(command.commandId, command);
      return json({ queued: true, commandId: command.commandId }, 202, env);
    } catch (e) { return json({ error: e.message || 'invalid_command' }, 400, env); }
  }

  if (path === '/device/results' && method === 'GET') {
    const id = String(url.searchParams.get('deviceId') || '');
    const wait = Math.max(0, Math.min(Number(url.searchParams.get('wait') || 0), 25000));
    const deadline = Date.now() + wait;
    let found = [...results.values()].filter((r) => r.deviceId === id);
    while (!found.length && Date.now() < deadline) {
      await sleep(500);
      found = [...results.values()].filter((r) => r.deviceId === id);
    }
    return json({ deviceId: id, results: found.slice(0, 20) }, 200, env);
  }

  if (path === '/device/list' && method === 'GET') {
    return json({ devices: [...devices.values()].map(({ token, ...d }) => d) }, 200, env);
  }
  if (path === '/device/revoke' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const id = String(body.deviceId || '');
    devices.delete(id);
    for (const [key, command] of commands) if (command.deviceId === id) commands.delete(key);
    return json({ ok: true, revoked: id }, 200, env);
  }
  return json({ error: 'not_found' }, 404, env);
}
