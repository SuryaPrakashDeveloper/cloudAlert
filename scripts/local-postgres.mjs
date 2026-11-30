import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import pg from 'pg';

// This helper manages only the cluster inside this checkout.
const root = resolve('.local');
const data = join(root, 'pgdata');
const passwordFile = join(root, 'cluster-password');
const envFile = resolve('.env.local');
const port = 55432;
const action = process.argv[2];
const secret = () => randomBytes(32).toString('base64url');

function findBin() {
  if (process.env.PG_BIN) return process.env.PG_BIN;
  const installed = join(process.env.ProgramFiles || 'C:/Program Files', 'PostgreSQL');
  if (existsSync(installed)) {
    const versions = readdirSync(installed).filter(v => /^\d+$/.test(v)).sort((a, b) => Number(b) - Number(a));
    const pinned = existsSync(join(data, 'PG_VERSION')) && readFileSync(join(data, 'PG_VERSION'), 'utf8').trim();
    const version = pinned || versions.find(v => existsSync(join(installed, v, 'bin', 'initdb.exe')));
    if (version) return join(installed, version, 'bin');
  }
  throw new Error('Set PG_BIN to the bin directory of your native PostgreSQL installation.');
}

function run(bin, name, args, accepted = [0]) {
  // On Windows the postmaster can inherit pg_ctl's pipe handles. Use a file for
  // start so Node can return as soon as pg_ctl has verified database readiness.
  const log = args[0] === 'start' ? openSync(join(root, 'startup.log'), 'a') : undefined;
  let result;
  try {
    result = spawnSync(join(bin, name + '.exe'), args, {
      encoding: 'utf8', windowsHide: true, stdio: log === undefined ? 'pipe' : ['ignore', log, log]
    });
  } finally { if (log !== undefined) closeSync(log); }
  if (result.error) throw result.error;
  if (!accepted.includes(result.status)) throw new Error(result.stderr || result.stdout || name + ' failed');
  return result.status;
}

async function main() {
  if (!['setup', 'start', 'stop'].includes(action)) throw new Error('Expected setup, start, or stop.');
  const bin = findBin();
  if (action === 'setup') {
    mkdirSync(root, { recursive: true });
    if (!existsSync(envFile)) {
      const lines = [
        'DATABASE_URL=postgresql://cloudalert:' + secret() + '@127.0.0.1:' + port + '/cloudalert',
        'ADMIN_PASSWORD=' + secret(), 'SESSION_SECRET=' + secret(), 'DEMO_INGEST_KEY=' + secret()
      ];
      writeFileSync(envFile, lines.join('\n') + '\n', { flag: 'wx', mode: 0o600 });
    }
    process.loadEnvFile(envFile);
    const url = new URL(process.env.DATABASE_URL);
    if (url.hostname !== '127.0.0.1' || url.port !== String(port) || url.username !== 'cloudalert' || url.pathname !== '/cloudalert') {
      throw new Error('For an externally configured DATABASE_URL, use db:migrate and db:seed directly.');
    }
    if (!existsSync(passwordFile)) writeFileSync(passwordFile, secret() + '\n', { flag: 'wx', mode: 0o600 });
    if (!existsSync(join(data, 'PG_VERSION'))) {
      run(bin, 'initdb', ['-D', data, '-U', 'cluster_admin', '-A', 'scram-sha-256', '--pwfile', passwordFile, '--encoding=UTF8', '--locale=C']);
    }
  }
  if (!existsSync(join(data, 'PG_VERSION'))) throw new Error('Run local:setup first.');
  const running = run(bin, 'pg_ctl', ['status', '-D', data], [0, 3]) === 0;
  if (action === 'stop') {
    if (running) run(bin, 'pg_ctl', ['stop', '-D', data, '-m', 'fast', '-w']);
    return;
  }
  if (!running) {
    run(bin, 'pg_ctl', ['start', '-D', data, '-l', join(root, 'postgres.log'), '-o', '-h 127.0.0.1 -p ' + port, '-w']);
  }
  if (action === 'setup') {
    const admin = new pg.Client({ host: '127.0.0.1', port, database: 'postgres', user: 'cluster_admin',
      password: readFileSync(passwordFile, 'utf8').trim(), connectionTimeoutMillis: 5000 });
    await admin.connect();
    try {
      if (!(await admin.query("SELECT 1 FROM pg_roles WHERE rolname = 'cloudalert'")).rowCount) {
        const { rows } = await admin.query("SELECT format('CREATE ROLE cloudalert LOGIN PASSWORD %L', $1::text) AS ddl",
          [decodeURIComponent(new URL(process.env.DATABASE_URL).password)]);
        await admin.query(rows[0].ddl);
      }
      if (!(await admin.query("SELECT 1 FROM pg_database WHERE datname = 'cloudalert'")).rowCount) {
        await admin.query('CREATE DATABASE cloudalert OWNER cloudalert');
      }
    } finally { await admin.end(); }
  }
  console.log('Local PostgreSQL is running on 127.0.0.1:' + port + '.');
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
