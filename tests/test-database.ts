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
  await admin.connect();
  try {
    await admin.query('CREATE SCHEMA ' + schema);
    const uri = new URL(base);
    uri.searchParams.set('options', '-csearch_path=' + schema);
    process.env.DATABASE_URL = uri.toString();
    if (migrate) await runScript('src/database/migrate.ts');
    await work();
  } finally {
    await endDatabase();
    process.env.DATABASE_URL = base;
    await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await admin.end();
  }
}
