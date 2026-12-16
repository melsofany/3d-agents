// Duty hours that the user owns, not the deploy.
//
// The five agents' windows used to live in characters.js, so changing one meant
// a code change and a deploy. This module keeps the defaults from characters.js
// and layers the saved rows from the database on top: whatever is saved wins,
// and a character with no saved row keeps the default. The bridge reads through
// here when it answers "is this character on duty", so a saved change takes
// effect on the next call without a deploy.
//
// A schedule is {days: ['sun'..], from: 'HH:MM', to: 'HH:MM', always: bool}.

import { characters, characterSpec, localClock, roster, dutyFor } from './config.js';

export const WEEK = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const HHMM = /^([01][0-9]|2[0-4]):([0-5][0-9])$/;
const TWENTY_FOUR = { days: WEEK.slice(), from: '00:00', to: '24:00', always: true };
// What a brand-new agent gets before anyone touches its hours: Sun-Thu, 09:00-18:00.
const NEW_AGENT_DEFAULT = { days: ['sun', 'mon', 'tue', 'wed', 'thu'], from: '09:00', to: '18:00', always: false };

function cleanDay(value) {
  const day = String(value || '').trim().toLowerCase().slice(0, 3);
  return WEEK.includes(day) ? day : '';
}

function cleanTime(value, fallback) {
  const text = String(value || '').trim();
  if (!HHMM.test(text)) return fallback;
  return text === '24:00' ? '24:00' : text.padStart(5, '0');
}

/** What the code ships with, before anyone saved anything. */
export function defaultSchedule(slug, env) {
  const spec = characterSpec(slug, env);
  if (!spec) return { ...NEW_AGENT_DEFAULT };
  const schedule = (spec && spec.schedule) || {};
  const days = (schedule.days && schedule.days.length ? schedule.days : WEEK)
    .map(cleanDay)
    .filter(Boolean);
  return {
    days: days.length ? days : WEEK.slice(),
    from: cleanTime(schedule.from, '00:00'),
    to: cleanTime(schedule.to, '24:00'),
    always: false
  };
}

/** One saved row, or a default, made safe to use. */
export function normalizeSchedule(input, fallback) {
  const base = fallback || { days: WEEK.slice(), from: '00:00', to: '24:00', always: false };
  const always = input && (input.always === true || input.always === 'true' || input.always === 1);
  if (always) return { ...TWENTY_FOUR };
  const days = Array.isArray(input && input.days)
    ? input.days.map(cleanDay).filter(Boolean)
    : base.days;
  const unique = WEEK.filter((day) => days.includes(day));
  return {
    days: unique.length ? unique : base.days,
    from: cleanTime(input && input.from, base.from),
    to: cleanTime(input && input.to, base.to),
    always: false
  };
}

export function isAlways(schedule) {
  return Boolean(schedule && schedule.always);
}

function toMinutes(value, fallback) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || ''));
  if (!match) return fallback;
  return Math.min(Number(match[1]) * 60 + Number(match[2]), 1440);
}

/** Is this schedule open right now, in the bridge timezone? */
export function isOnDuty(schedule, now, timezone) {
  const clock = localClock(now, timezone);
  if (!schedule) return false;
  if (schedule.always) return true;
  const from = toMinutes(schedule.from, 0);
  const to = toMinutes(schedule.to, 1440);
  const overnight = to <= from;
  const inWindow = overnight
    ? clock.minutes >= from || clock.minutes < to
    : clock.minutes >= from && clock.minutes < to;
  return schedule.days.includes(clock.weekday) && inWindow;
}

/** A duty state in the same shape the bridge already returns. */
export function dutyState(slug, schedule, env, now) {
  const clock = localClock(now, roster(env).timezone);
  const spec = characterSpec(slug, env);
  return {
    character: slug,
    name: (spec && spec.name) || slug,
    known: Boolean(spec),
    onDuty: isOnDuty(schedule, now, roster(env).timezone),
    window: { days: schedule.days, from: schedule.from, to: schedule.to },
    always: Boolean(schedule.always),
    clock,
    timezone: roster(env).timezone
  };
}

/** Every saved row, keyed by character. Missing rows fall back to characters.js. */
export async function savedSchedules(store) {
  if (!store || typeof store.listSchedules !== 'function') return {};
  try {
    const rows = await store.listSchedules();
    const out = {};
    for (const row of rows || []) out[row.character] = row;
    return out;
  } catch (e) {
    return {}; // a database hiccup must not take the schedule down
  }
}

/** The schedule in force for one character: saved row first, code default second. */
export async function scheduleFor(slug, env, store) {
  const saved = await savedSchedules(store);
  const fallback = defaultSchedule(slug, env);
  if (!saved[slug]) return fallback;
  return normalizeSchedule(saved[slug], fallback);
}

/** Every character's schedule and duty state, for the app and the status page. */
export async function scheduleTable(env, store, now) {
  const saved = await savedSchedules(store);
  const out = Object.keys(characters(env)).map((slug) => {
    const schedule = normalizeSchedule(saved[slug], defaultSchedule(slug, env));
    return { ...dutyState(slug, schedule, env, now), schedule, connected: true };
  });
  // The roster Ahmed actually edits lives in Paperclip. Anyone he adds there
  // shows up here on its own; anyone the bridge does not serve is marked as not
  // connected instead of being hidden.
  const paperclip = await paperclipAgents(env);
  const live = new Set();
  const clock = localClock(now, roster(env).timezone);
  for (const agent of paperclip.agents) {
    const bridgeSlug = bridgeKeyForAgent(agent, env);
    if (bridgeSlug) { live.add(bridgeSlug); continue; }
    const key = 'pc-' + agent.id;
    live.add(key);
    const schedule = normalizeSchedule(saved[key], { ...NEW_AGENT_DEFAULT });
    out.push({
      character: key,
      name: agent.name,
      known: false,
      connected: false,
      paperclipStatus: agent.status,
      onDuty: isOnDuty(schedule, now, roster(env).timezone),
      window: { days: schedule.days, from: schedule.from, to: schedule.to },
      always: Boolean(schedule.always),
      clock,
      timezone: roster(env).timezone,
      schedule
    });
  }
  // An agent that left Paperclip loses its saved hours. Bridge characters keep
  // theirs: only pc- rows are cleaned, and only when the roster was readable.
  if (!paperclip.error && typeof store.deleteSchedulesExcept === 'function') {
    try {
      await store.deleteSchedulesExcept('pc-', Array.from(live));
    } catch (e) {
      // a cleanup hiccup must not take the schedule page down
    }
  }
  return out;
}

/** Save one character's window. Returns the state that is now in force. */
export async function saveSchedule(slug, input, env, store) {
  const spec = characterSpec(slug, env);
  const paperclipOnly = !spec && /^pc-[a-z0-9-]{1,64}$/i.test(slug);
  if (!spec && !paperclipOnly) return { error: 'unknown_character' };
  const schedule = normalizeSchedule(input, spec ? defaultSchedule(slug, env) : { ...NEW_AGENT_DEFAULT });
  if (typeof store.saveSchedule === 'function') {
    await store.saveSchedule({ character: slug, ...schedule, updatedAt: Date.now() });
  }
  if (spec) return { ...dutyState(slug, schedule, env), schedule };
  const clock = localClock(undefined, roster(env).timezone);
  return {
    character: slug,
    name: slug,
    known: false,
    connected: false,
    onDuty: isOnDuty(schedule, undefined, roster(env).timezone),
    window: { days: schedule.days, from: schedule.from, to: schedule.to },
    always: Boolean(schedule.always),
    clock,
    timezone: roster(env).timezone,
    schedule
  };
}

/** A code-default duty state, for callers that have no store. */
export function defaultDutyState(slug, env, now) {
  return dutyFor(slug, env, now);
}

/* ---- Paperclip: the roster comes from the app, not from this file ---------
 *
 * Ahmed adds and removes agents in Paperclip. The bridge reads that list with a
 * dedicated service account (viewer) and signs in again whenever the session
 * expires. If Paperclip is unreachable the bridge keeps serving its own five
 * characters; the schedule page just shows no extra agents.
 */

let pcSession = null;
let pcLastError = null;

function pcBase(env) {
  return String(env.PAPERCLIP_URL || '').replace(/\/+$/, '');
}

function pcConfigured(env) {
  return Boolean(pcBase(env) && env.PAPERCLIP_COMPANY_ID && env.PAPERCLIP_EMAIL && env.PAPERCLIP_PASSWORD);
}

async function pcLogin(env) {
  const res = await fetch(pcBase(env) + '/api/auth/sign-in/email', {
    method: 'POST',
    body: JSON.stringify({ email: env.PAPERCLIP_EMAIL, password: env.PAPERCLIP_PASSWORD }),
    // Paperclip's auth layer checks where a sign-in came from; send the origin
    // a browser would send so a server-to-server sign-in is accepted.
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      origin: pcBase(env),
      referer: pcBase(env) + '/'
    }
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error('paperclip_signin_' + res.status + (detail ? ':' + detail.slice(0, 120) : ''));
  }
  const raw = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : [res.headers.get('set-cookie')].filter(Boolean);
  const cookie = raw.map((line) => String(line).split(';')[0]).filter(Boolean).join('; ');
  if (!cookie) throw new Error('paperclip_no_cookie');
  pcSession = cookie;
  return cookie;
}

/** The agents Paperclip says exist, or an error the caller can ignore. */
/** The last Paperclip failure, for the status page and /health. */
export function paperclipLastError() {
  return pcLastError;
}

export async function paperclipAgents(env) {
  const result = await paperclipAgentsInner(env);
  pcLastError = result.error;
  return result;
}

async function paperclipAgentsInner(env) {
  if (!pcConfigured(env)) return { agents: [], error: 'not_configured' };
  const company = String(env.PAPERCLIP_COMPANY_ID).trim();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let cookie = pcSession;
    if (!cookie) {
      try {
        cookie = await pcLogin(env);
      } catch (error) {
        return { agents: [], error: String(error.message || error) };
      }
    }
    let res;
    try {
      res = await fetch(pcBase(env) + '/api/companies/' + encodeURIComponent(company) + '/agents', {
        headers: { cookie, accept: 'application/json' }
      });
    } catch (error) {
      return { agents: [], error: 'paperclip_unreachable' };
    }
    if (res.status === 401 || res.status === 403) {
      pcSession = null;
      continue;
    }
    if (!res.ok) return { agents: [], error: 'paperclip_' + res.status };
    const rows = await res.json().catch(() => null);
    if (!Array.isArray(rows)) return { agents: [], error: 'paperclip_bad_json' };
    return {
      agents: rows.map((row) => ({
        id: String(row.id),
        name: String(row.name || row.id),
        status: String(row.status || ''),
        lifecycleState: String(row.lifecycleState || '')
      })),
      error: null
    };
  }
  return { agents: [], error: 'paperclip_unauthorized' };
}

/** Which bridge character a Paperclip agent is, if any. */
function bridgeKeyForAgent(agent, env) {
  const roster_ = characters(env) || {};
  const wanted = [agent.id.toLowerCase(), String(agent.name || '').trim().toLowerCase()];
  for (const slug of Object.keys(roster_)) {
    const spec = roster_[slug] || {};
    if (wanted.indexOf(slug.toLowerCase()) >= 0) return slug;
    if (spec.name && wanted.indexOf(String(spec.name).trim().toLowerCase()) >= 0) return slug;
  }
  return null;
}
