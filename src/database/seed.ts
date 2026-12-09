import { createHash } from 'node:crypto';
import { endDatabase, transaction } from './connection.ts';

try {
  const key = process.env.DEMO_INGEST_KEY;
  if (!key || key.length < 32) throw new Error('Set a random DEMO_INGEST_KEY of at least 32 characters.');
  await transaction(async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('cloudalert:seed'))");
    await client.query(`
      INSERT INTO teams (name, alert_email) VALUES ('Platform Engineering', $1)
      ON CONFLICT (name) DO UPDATE SET alert_email = EXCLUDED.alert_email
      WHERE EXCLUDED.alert_email IS NOT NULL`, [process.env.ALERT_RECIPIENT_EMAIL?.trim() || null]);
    await client.query(`
      INSERT INTO services (owner_team_id, slug, name)
      SELECT id, 'checkout-api', 'Checkout API' FROM teams WHERE name = 'Platform Engineering'
      ON CONFLICT (slug) DO NOTHING`);
    await client.query(`
      INSERT INTO environments (service_id, name, is_demo, healthcheck_url)
      SELECT id, 'staging', true, 'http://127.0.0.1:4001/health' FROM services WHERE slug = 'checkout-api'
      ON CONFLICT (service_id, name) DO UPDATE SET healthcheck_url = EXCLUDED.healthcheck_url
      WHERE environments.is_demo`);
    const env = await client.query(`
      SELECT e.id FROM environments e JOIN services s ON s.id = e.service_id
      WHERE s.slug = 'checkout-api' AND e.name = 'staging' AND e.is_demo`);
    if (!env.rowCount) throw new Error('Existing checkout-api / staging is not a demo environment.');
    const envId = env.rows[0].id;
    await client.query(`
      INSERT INTO ingest_keys (environment_id, label, key_prefix, key_hash)
      VALUES ($1, 'Local demo', $2, $3) ON CONFLICT (key_hash) DO NOTHING`,
      [envId, key.slice(0, 8), createHash('sha256').update(key).digest('hex')]);
    await client.query(`
      INSERT INTO alert_rules (environment_id, rule_type, sustained_seconds)
      VALUES ($1, 'SERVICE_DOWN', 30), ($1, 'COLLECTOR_SILENT', 0)
      ON CONFLICT (environment_id, rule_type) DO NOTHING`, [envId]);
  });
  console.log('Seed ready: checkout-api / staging.');
} finally {
  await endDatabase();
}
