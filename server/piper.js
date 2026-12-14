// Piper speech, generated on this server and streamed as it is produced.
//
// One voice, one path. A single python worker holds the model in memory, so a
// line starts in a couple of hundred milliseconds instead of reloading the
// model for every request. Three things keep it inside a 512 MB instance:
//   * the text is cut into short sentences before it reaches the worker, so no
//     single synthesis can balloon the process;
//   * one request at a time, with a short queue and a polite 503 when it is full;
//   * the worker is restarted when its memory passes a safe line, instead of
//     refusing speech for the rest of the day.
// Nothing here calls Gemini, Groq or any other provider, and there is no second
// voice to fall back to.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const SERVICE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'piper_service.py');
const MAX_QUEUE = Number(process.env.PIPER_MAX_QUEUE || 3);
const BOOT_TIMEOUT_MS = Number(process.env.PIPER_BOOT_TIMEOUT_MS || 30000);
// A sentence short enough that one synthesis stays small, and a hard ceiling on
// how much text one request may carry.
const PIECE_CHARS = Number(process.env.PIPER_PIECE_CHARS || 160);
const MAX_TEXT_CHARS = Number(process.env.PIPER_MAX_TEXT_CHARS || 1200);
// Past this, the worker is restarted between requests rather than pushed further.
const RECYCLE_MB = Number(process.env.PIPER_RECYCLE_MB || 400);
// Piper writes one piece per sentence with no gap, so the pieces are joined with
// a short pause; without it the sentences run into each other.
const SILENCE_MS = Number(process.env.PIPER_SENTENCE_SILENCE_MS || 120);

let worker = null;
let sampleRate = 0;
let bootPromise = null;
let pending = [];
let active = null;             // { controller, pieces, index }
let frames = Buffer.alloc(0);

/** Cut a reply into short sentences: the worker never gets one huge line. */
export function splitForSpeech(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT_CHARS);
  if (!clean) return [];
  // Only at the end of a sentence: splitting at a comma cuts the prosody in half.
  const sentences = clean.split(/(?<=[.!?؟])\s+/);
  const pieces = [];
  for (const sentence of sentences) {
    let rest = sentence.trim();
    while (rest.length > PIECE_CHARS) {
      let cut = rest.lastIndexOf(' ', PIECE_CHARS);
      if (cut < 40) cut = PIECE_CHARS;
      pieces.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest) pieces.push(rest);
  }
  return pieces.filter(Boolean);
}

function rssMb(pid) {
  try {
    const m = /VmRSS:\s+(\d+) kB/.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'));
    return m ? Number(m[1]) / 1024 : 0;
  } catch (e) {
    return 0;
  }
}

export function memoryMb() {
  const self = process.memoryUsage().rss / 1048576;
  return self + (worker ? rssMb(worker.pid) : 0);
}

function failAll(err) {
  if (active) {
    try { active.controller.error(err); } catch (e) { /* already gone */ }
    active = null;
  }
  for (const item of pending) {
    try { item.controller.error(err); } catch (e) { /* already gone */ }
  }
  pending = [];
}

function onFrame(payload) {
  if (!active) {
    if (payload.length && payload[0] === 0x7b) {
      try { sampleRate = Number(JSON.parse(payload.toString('utf8')).sample_rate) || sampleRate; } catch (e) { /* not metadata */ }
    }
    return;
  }
  if (payload.length) {
    try { active.controller.enqueue(new Uint8Array(payload)); } catch (e) { /* stream cancelled */ }
    return;
  }
  // end of one piece: hand the next one to the worker, or finish the request
  if (active.index + 1 < active.pieces.length) {
    active.index += 1;
    const gap = Math.round((sampleRate || 22050) * (SILENCE_MS / 1000));
    if (gap > 0) {
      try { active.controller.enqueue(new Uint8Array(gap * 2)); } catch (e) { /* stream cancelled */ }
    }
    writePiece(active.pieces[active.index]);
    return;
  }
  try { active.controller.close(); } catch (e) { /* already closed */ }
  active = null;
  pump();
}

function onData(chunk) {
  frames = frames.length ? Buffer.concat([frames, chunk]) : chunk;
  for (;;) {
    if (frames.length < 4) return;
    const len = frames.readUInt32BE(0);
    if (frames.length < 4 + len) return;
    const payload = frames.subarray(4, 4 + len);
    frames = frames.subarray(4 + len);
    onFrame(payload);
  }
}

function writePiece(text) {
  if (!worker) return;
  try {
    worker.stdin.write(JSON.stringify({ text }) + '\n');
  } catch (e) {
    failAll(e);
  }
}

function boot(model, python) {
  if (bootPromise) return bootPromise;
  bootPromise = new Promise((resolve, reject) => {
    let settled = false;
    const done = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err); else resolve();
    };
    const timer = setTimeout(() => done(new Error('piper worker did not start')), BOOT_TIMEOUT_MS);
    frames = Buffer.alloc(0);
    const child = spawn(python, [SERVICE, model], { stdio: ['pipe', 'pipe', 'pipe'] });
    worker = child;
    // A replaced worker still fires its own events; they must not touch the one
    // that took its place.
    child.stdout.on('data', (chunk) => {
      if (worker !== child) return;
      onData(chunk);
      if (sampleRate) done(null);
    });
    child.stderr.on('data', (b) => {
      const line = String(b).trim();
      if (line) console.error('piper:', line.slice(0, 300));
    });
    child.on('error', (e) => { if (worker === child) done(e); });
    child.on('close', (code) => {
      if (worker !== child) { done(new Error('piper worker replaced')); return; }
      const err = new Error('piper worker exited with ' + code);
      worker = null;
      sampleRate = 0;
      bootPromise = null;
      done(err);
      failAll(err);
    });
    child.stdin.on('error', () => { /* worker went away */ });
  });
  return bootPromise;
}

function pump() {
  if (active || !pending.length || !worker || !sampleRate) return;
  const next = pending.shift();
  active = { controller: next.controller, pieces: next.pieces, index: 0 };
  writePiece(active.pieces[0]);
}

/** Stop the worker so the next request starts from a clean, small process. */
function recycle() {
  const old = worker;
  worker = null;
  sampleRate = 0;
  bootPromise = null;
  frames = Buffer.alloc(0);
  if (old) {
    try { old.kill('SIGKILL'); } catch (e) { /* already gone */ }
    console.error('piper: worker restarted (memory passed ' + RECYCLE_MB + 'MB)');
  }
}

export async function ensurePiper(env) {
  if (worker && sampleRate) return { sampleRate };
  if (!env.PIPER_MODEL) return { error: 'tts_unavailable', detail: 'PIPER_MODEL is not set', status: 503 };
  try {
    await boot(env.PIPER_MODEL, env.PIPER_PYTHON || 'python3');
    return { sampleRate };
  } catch (e) {
    return { error: 'tts_unavailable', detail: String((e && e.message) || e), status: 503 };
  }
}

/** One reply as a stream of raw PCM, a sentence at a time. */
export async function piperSpeech(text, env) {
  const pieces = splitForSpeech(text);
  if (!pieces.length) return { error: 'empty_text', status: 400 };

  // A heavy worker is replaced before it serves the next line, never mid-line.
  if (!active && !pending.length && worker && memoryMb() > RECYCLE_MB) recycle();

  const ready = await ensurePiper(env);
  if (ready.error) return ready;

  if (pending.length >= MAX_QUEUE) {
    return { error: 'tts_busy', detail: 'queue full', status: 503 };
  }

  let controllerRef = null;
  const stream = new ReadableStream({
    start(controller) { controllerRef = controller; },
    cancel() {
      pending = pending.filter((item) => item.controller !== controllerRef);
      if (active && active.controller === controllerRef) {
        // let the worker finish this piece, but stop handing it more
        active = { controller: { enqueue() {}, close() {}, error() {} }, pieces: [''], index: 0 };
      }
    }
  });

  pending.push({ pieces, controller: controllerRef });
  pump();
  return { stream, sampleRate };
}

/** Warm the worker at boot so the first line is not the slow one. */
export function startPiper(env) {
  if (env && (env.AUDIO_MODE || 'instinct') === 'piper' && env.PIPER_MODEL) {
    ensurePiper(env).catch((e) => console.error('piper warm-up failed:', e.message));
  }
}
