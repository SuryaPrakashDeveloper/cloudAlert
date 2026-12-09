import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { database, transaction } from '../src/database/connection.ts';
import { checkHealth, checkSilence } from '../src/worker/monitoring.ts';
import { POST } from '../src/app/api/ingest/heartbeat/route.ts';
import { claimNotice, processOutbox } from '../src/modules/notifications/outbox.ts';
import { DeliveryError, resend } from '../src/modules/notifications/provider.ts';
import type { EmailMessage } from '../src/modules/notifications/provider.ts';
import { adminCookieOptions, loginPath, safeNext } from '../src/modules/auth/return-path.ts';
import { withTestDatabase, runScript } from './test-database.ts';

test('incident deep links survive login and only local destinations are allowed', () => {
  const path = '/incidents/123';
  assert.equal(adminCookieOptions.sameSite, 'lax');
  for (const failed of [false,true]) {
    const url = new URL(loginPath(path, failed), 'http://localhost');
    assert.equal(safeNext(url.searchParams.get('next')), path);
    assert.equal(url.searchParams.has('error'), failed);
  }
  for (const bad of ['https://elsewhere.invalid', '//elsewhere.invalid', '/\\elsewhere.invalid', '/x/..//elsewhere.invalid', '/%2felsewhere.invalid']) {
    assert.equal(safeNext(bad), '/');
  }
});

test('real probes create atomic, deduplicated incidents, frozen notices and recoveries', async t => {
  await withTestDatabase(async () => {
    await runScript('src/database/seed.ts');
    let healthy = false;
    const server = createServer((_req,res) => res.writeHead(healthy ? 200 : 503).end());
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const address = server.address();
      assert.ok(address && typeof address === 'object');
      await database().query('UPDATE environments SET healthcheck_url=$1', ['http://127.0.0.1:' + address.port + '/health']);
      const health = () => transaction(checkHealth);
      const silence = () => transaction(checkSilence);
      const q = (sql: string) => database().query(sql);
      const stale = () => q("UPDATE environments SET last_telemetry_at=now()-interval '130 seconds'");
      const breach = () => q("UPDATE rule_states SET pending_since=now()-interval '35 seconds' WHERE status='PENDING'");
      const inbox: EmailMessage[] = [];
      const provider = { send: async (message: EmailMessage) => { inbox.push(message); return 'stub-' + message.key; } };
      await t.test('a transient failure leaves no incident or notification', async () => {
        await health(); healthy=true; await health();
        assert.equal((await q('SELECT id FROM incidents')).rowCount, 0);
        assert.equal((await q('SELECT * FROM notification_outbox')).rowCount, 0);
      });
      await t.test('missing team recipient rolls back the entire firing transition', async () => {
        healthy=false; await health(); await breach();
        await q('UPDATE teams SET alert_email=NULL');
        await assert.rejects(health(), /Missing alert_email/);
        assert.equal((await q('SELECT status FROM rule_states')).rows[0].status,'PENDING');
        assert.equal((await q('SELECT * FROM incidents')).rowCount,0);
        assert.equal((await q('SELECT * FROM incident_events')).rowCount,0);
        await database().query('UPDATE teams SET alert_email=$1', [process.env.ALERT_RECIPIENT_EMAIL]);
      });
      await t.test('sustained outage opens once, refreshes last_seen_at and suppresses silence', async () => {
        await health();
        const opened = (await q('SELECT * FROM incidents')).rows[0];
        await q("UPDATE incidents SET last_seen_at=now()-interval '125 seconds',opened_at=now()-interval '130 seconds'");
        await stale(); await silence(); await health();
        const incidents = await q('SELECT * FROM incidents');
        assert.equal(incidents.rowCount,1);
        assert.equal(incidents.rows[0].id,opened.id);
        assert.ok(incidents.rows[0].last_seen_at > incidents.rows[0].opened_at);
        const notice = (await q('SELECT * FROM notification_outbox')).rows[0];
        assert.equal(notice.notification_key,opened.id + ':OPENING');
        assert.match(notice.body_text,/checkout-api/);
        assert.ok(notice.body_html.includes('/incidents/' + opened.id));
        assert.ok(notice.body_text.includes(notice.id));
        assert.deepEqual((await q('SELECT event_type FROM incident_events')).rows,[{event_type:'OPENED'}]);
      });
      await t.test('a crashed claim is replayed with the identical key and payload; stale completions lose the lease', async () => {
        let first: EmailMessage | undefined;
        await processOutbox({ send: async message => {
          first=message;
          await q("UPDATE notification_outbox SET locked_until=now()-interval '1 second'");
          return 'original-acceptance';
        }});
        assert.equal((await q('SELECT status FROM notification_outbox')).rows[0].status,'SENDING');
        await processOutbox(provider);
        assert.deepEqual(inbox[0],first);
        assert.deepEqual((await q('SELECT status,attempts FROM notification_outbox')).rows,[{status:'SENT',attempts:2}]);
      });
      await t.test('healthy observations resolve the same incident exactly once',async () => {
        healthy=true; await health(); await health();
        assert.equal((await q('SELECT state FROM incidents')).rows[0].state,'RESOLVED');
        assert.deepEqual((await q('SELECT event_type FROM incident_events ORDER BY created_at')).rows.map(r=>r.event_type),['OPENED','RESOLVED']);
        assert.deepEqual((await q('SELECT event_type FROM notification_outbox ORDER BY created_at')).rows.map(r=>r.event_type),['OPENING','RECOVERY']);
        await processOutbox(provider);
      });
      await t.test('silence while healthy opens once and an authenticated heartbeat resolves it immediately', async () => {
        await silence(); await silence();
        const notices = () => q("SELECT o.* FROM notification_outbox o JOIN incidents i ON i.id=o.incident_id WHERE i.fingerprint LIKE 'collector_silent:%' ORDER BY o.created_at");
        assert.equal((await notices()).rowCount,1);
        const reply = await POST(new Request('http://localhost/api/ingest/heartbeat',{method:'POST',headers:{authorization:'Bearer '+process.env.DEMO_INGEST_KEY}}));
        assert.equal(reply.status,200);
        await silence();
        const rows=(await notices()).rows;
        assert.deepEqual(rows.map(r=>r.event_type),['OPENING','RECOVERY']);
        assert.ok(rows[1].body_text.includes('Heartbeat received'));
      });
      await t.test('transient failures back off, expired claims fail visibly, and recovery waits for opening',async () => {
        await processOutbox({ send: async () => { throw new DeliveryError('Rate limited', true, 30); } });
        const row=(await q("SELECT * FROM notification_outbox WHERE status='PENDING' AND event_type='OPENING'")).rows[0];
        assert.equal(row.last_error,'Rate limited');
        assert.ok(row.next_attempt_at.getTime()>Date.now()+25000);
        assert.equal(await claimNotice(),undefined);
        await database().query("UPDATE notification_outbox SET retry_deadline=now()-interval '1 second' WHERE id=$1",[row.id]);
        await processOutbox({send:async()=>{throw new DeliveryError('Invalid sender',false);}});
        assert.deepEqual((await q("SELECT status FROM notification_outbox WHERE status='FAILED'")).rows.length,2);
      });
    } finally {
      const closed = once(server,'close'); server.close(); server.closeAllConnections(); await closed;
    }
  });
});

test('Resend adapter sends the frozen envelope and retries a concurrent request', async t => {
  const previous=process.env.RESEND_API_KEY;
  process.env.RESEND_API_KEY='test-key';
  const message={key:'test:OPENING',from:'sender@example.invalid',to:'to@example.invalid',subject:'Issue',html:'<p>Issue</p>',text:'Issue'};
  let calls=0;
  t.mock.method(globalThis,'fetch',async (url: string, init: RequestInit) => {
    assert.equal(url,'https://api.resend.com/emails');
    assert.equal(new Headers(init.headers).get('Idempotency-Key'),message.key);
    assert.deepEqual(JSON.parse(String(init.body)),{from:message.from,to:[message.to],subject:message.subject,html:message.html,text:message.text});
    return ++calls===1 ? Response.json({name:'concurrent_idempotent_requests'},{status:409}) : Response.json({id:'stub-id'});
  });
  try {
    await assert.rejects(resend.send(message),(e: unknown)=> e instanceof DeliveryError && e.retryable);
    assert.equal(await resend.send(message),'stub-id');
  } finally {
    if (previous === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY=previous;
  }
});
