// Node entry point so the same worker runs on Render (and anywhere Node 18+ runs).
// It adapts Node's http request/response to the Web Request/Response the worker uses.

import http from 'node:http';
import { Readable } from 'node:stream';
import worker from './worker.js';
import { startPiper } from './piper.js';

const port = process.env.PORT || 10000;

const server = http.createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const url = `http://${req.headers.host || 'localhost'}${req.url}`;
    const request = new Request(url, {
      method: req.method,
      headers: req.headers,
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body
    });
    const response = await worker.fetch(request, process.env);
    const headers = {};
    response.headers.forEach((v, k) => { headers[k] = v; });
    res.writeHead(response.status, headers);
    // Speech arrives as a stream while it is being generated, so the first
    // chunk leaves this server the moment piper produces it. Buffering the
    // whole clip here would give the app the same multi-second silence it had
    // when the voice came from a renderer somewhere else.
    if (response.body) {
      Readable.fromWeb(response.body).pipe(res);
    } else {
      res.end(Buffer.from(await response.arrayBuffer()));
    }
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'server_error', message: String(e && e.message || e) }));
  }
});

// Free Render instances sleep after 15 idle minutes, and a cold start is a
// 40-60s wait on the first message. A ping every 10 minutes keeps it awake.
const selfUrl = process.env.RENDER_EXTERNAL_URL;
if (selfUrl) {
  const ping = () => fetch(`${selfUrl}/health`, { cache: 'no-store' }).catch(() => {});
  setInterval(ping, 10 * 60 * 1000);
  setTimeout(ping, 5000);
  console.log('keep-alive ping every 10 min ->', selfUrl);
}

server.listen(port, () => {
  // Load the voice once at boot: the first line after a deploy should not pay
  // for the model load that every later line skips.
  startPiper(process.env);
  console.log(`agents backend listening on ${port}`);
  console.log('audio: instinct only (no external tts provider)');
  console.log('bridge token:', process.env.BRIDGE_TOKEN ? 'set' : 'MISSING');
  console.log('gemini key:', process.env.GEMINI_API_KEY ? 'set' : 'MISSING');
});
