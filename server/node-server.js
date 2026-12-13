// Node entry point so the same worker runs on Render (and anywhere Node 18+ runs).
// It adapts Node's http request/response to the Web Request/Response the worker uses.

import http from 'node:http';
import worker from './worker.js';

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
    const buf = Buffer.from(await response.arrayBuffer());
    res.writeHead(response.status, headers);
    res.end(buf);
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'server_error', message: String(e && e.message || e) }));
  }
});

server.listen(port, () => {
  console.log(`agents backend listening on ${port}`);
  console.log('tts provider:', process.env.TTS_PROVIDER || 'gemini');
  console.log('gemini key:', process.env.GEMINI_API_KEY ? 'set' : 'MISSING');
});
