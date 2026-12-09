import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { database, transaction } from '../src/database/connection.ts';
import { syncIncident } from '../src/modules/incidents/lifecycle.ts';
import { processOutbox } from '../src/modules/notifications/outbox.ts';
import { DeliveryError } from '../src/modules/notifications/provider.ts';
import { withTestDatabase, runScript } from './test-database.ts';

test('built dashboard preserves incident links, shows the timeline and surfaces failed delivery', async () => {
  await withTestDatabase(async () => {
    await runScript('src/database/seed.ts');
    await transaction(async client => {
      const { rows } = await client.query(`
        INSERT INTO rule_states (rule_id,status,last_checked_at,last_detail)
        SELECT id,'FIRING',now(),'Health probe returned HTTP 503'
        FROM alert_rules WHERE rule_type='SERVICE_DOWN' RETURNING rule_id`);
      await syncIncident(client, rows[0].rule_id);
    });
    await processOutbox({ send: async () => { throw new DeliveryError('Test sender unavailable', false); } });
    const id = (await database().query('SELECT id FROM incidents')).rows[0].id;
    const path = '/incidents/' + id;
    const reservation = createServer().listen(0, '127.0.0.1');
    await once(reservation, 'listening');
    const address = reservation.address();
    assert.ok(address && typeof address === 'object');
    const closed = once(reservation, 'close');
    reservation.close();
    await closed;
    const origin = 'http://127.0.0.1:' + address.port;
    const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', String(address.port)], {
      env: process.env, windowsHide: true, stdio: 'ignore'
    });
    const fetchPage = (route: string, options?: RequestInit) => fetch(origin + route, { redirect: 'manual', ...options });
    try {
      const deadline = Date.now() + 30000;
      while (true) {
        const ready = await fetchPage('/login').catch(() => null);
        if (ready?.ok) break;
        assert.ok(server.exitCode === null && Date.now() < deadline, 'Built server starts');
        await delay(200);
      }
      const anonymous = await fetchPage(path);
      const destination = anonymous.headers.get('location');
      assert.ok(destination);
      const login = new URL(destination, origin);
      assert.equal(login.pathname, '/login');
      assert.equal(login.searchParams.get('next'), path);
      const formHtml = await (await fetch(login)).text();
      assert.ok(formHtml.includes('value="' + path + '"'));
      const form = new FormData();
      const action = /name="(\$ACTION_[^"]+)"/.exec(formHtml);
      assert.ok(action);
      form.set(action[1], '');
      form.set('next', path);
      form.set('password', process.env.ADMIN_PASSWORD!);
      const signedIn = await fetchPage('/login', { method: 'POST', headers: { origin }, body: form });
      assert.equal(signedIn.headers.get('location'), path);
      const cookie = signedIn.headers.get('set-cookie') || '';
      assert.match(cookie, /SameSite=Lax/i);
      assert.match(cookie, /HttpOnly/i);
      const headers = { cookie: cookie.split(';')[0] };
      const detail = await fetchPage(path, { headers });
      assert.equal(detail.status, 200);
      const html = await detail.text();
      for (const item of ['Incident timeline', 'OPENED', 'OPENING', 'FAILED', 'Test sender unavailable', 'checkout-api']) {
        assert.ok(html.includes(item), item);
      }
      const overview = await (await fetchPage('/', { headers })).text();
      assert.ok(overview.includes('Failed email deliveries'));
      assert.ok(overview.includes('href="' + path + '"'));
      assert.equal((await fetchPage('/incidents/invalid', { headers })).status, 404);
    } finally {
      if (server.exitCode === null && server.signalCode === null) {
        const exited = once(server, 'exit');
        server.kill();
        await exited;
      }
    }
  });
});
