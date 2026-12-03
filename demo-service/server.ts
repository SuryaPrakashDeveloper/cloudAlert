import { createServer } from 'node:http';
import { once } from 'node:events';

const key = process.env.DEMO_INGEST_KEY;
if (!key) throw new Error('Set DEMO_INGEST_KEY in .env.local first.');
const heartbeatUrl = new URL('/api/ingest/heartbeat', process.env.CLOUDALERT_URL || 'http://127.0.0.1:3000');
let paused = process.argv.includes('--paused');
let inFlight: AbortController | undefined;

async function heartbeat() {
  if (paused || inFlight) return;
  const controller = new AbortController();
  inFlight = controller;
  try {
    const response = await fetch(heartbeatUrl, { method: 'POST', redirect: 'error',
      headers: { authorization: 'Bearer ' + key },
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]) });
    await response.body?.cancel();
    if (!response.ok) console.error('Heartbeat rejected with HTTP', response.status);
  } catch (error) {
    if (!controller.signal.aborted) console.error('Heartbeat failed:', error instanceof Error ? error.message : 'unreachable');
  } finally { inFlight = undefined; }
}

const server = createServer((request, response) => {
  response.setHeader('content-type', 'application/json');
  if (request.method === 'GET' && request.url === '/health') {
    response.end(JSON.stringify({ healthy: true, heartbeatPaused: paused }));
    return;
  }
  const control = request.url;
  if (request.method === 'POST' && (control === '/_demo/heartbeat/pause' || control === '/_demo/heartbeat/resume')) {
    // CLI-only demo control. Reject cross-origin browser submissions.
    if (request.headers.origin || request.headers.host !== '127.0.0.1:4001') {
      response.writeHead(403).end(); return;
    }
    paused = control.endsWith('/pause');
    if (paused) inFlight?.abort(); else void heartbeat();
    response.end(JSON.stringify({ heartbeatPaused: paused }));
    return;
  }
  response.writeHead(404).end();
});

server.listen(4001, '127.0.0.1');
await once(server, 'listening');
console.log('Demo service listening on http://127.0.0.1:4001');
void heartbeat();
const interval = setInterval(heartbeat, 15000);
function stop() {
  clearInterval(interval);
  paused = true;
  inFlight?.abort();
  server.close();
  server.closeAllConnections();
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
