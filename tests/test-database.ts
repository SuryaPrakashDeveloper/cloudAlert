import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import pg from 'pg';
import { endDatabase } from '../src/database/connection.ts';

const exec = promisify(execFile);
export function runScript(path: string, ...args: string[]) {
  return exec(process.execPath, [path, ...args], { env: process.env, windowsHide: true });
}

export async function withTestDatabase(work: () => Promise<void>, migrate = true) {
  const base = process.env.DATABASE_URL;
  if (!base) throw new Error('DATABASE_URL is required');
  const schema = 'cloudalert_test_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Client({ connectionString: base });
  const testConfig = {
    ALERT_RECIPIENT_EMAIL: 'oncall@example.invalid', RESEND_FROM_EMAIL: 'alerts@example.invalid',
    RESEND_API_KEY: '', APP_BASE_URL: 'http://127.0.0.1:3000',
    DEMO_INGEST_KEY: randomUUID(), ADMIN_PASSWORD: randomUUID(), SESSION_SECRET: randomUUID()
  };
  const previous = Object.entries(testConfig).map(([key]) => [key, process.env[key]] as const);
  await admin.connect();
  try {
    await admin.query('CREATE SCHEMA ' + schema);
    const uri = new URL(base);
    uri.searchParams.set('options', '-csearch_path=' + schema);
    process.env.DATABASE_URL = uri.toString();
    Object.assign(process.env, testConfig);
    if (migrate) await runScript('src/database/migrate.ts');
    await work();
  } finally {
    await endDatabase();
    process.env.DATABASE_URL = base;
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await admin.end();
  }
}
