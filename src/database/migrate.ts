import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { database, transaction } from './connection.ts';

const directory = new URL('./migrations/', import.meta.url);
try {
  const files = (await readdir(directory)).filter(name => /^\d+_[\w-]+\.sql$/.test(name)).sort();
  await transaction(async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('cloudalert:migrations'))");
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
    for (const name of files) {
      const sql = await readFile(new URL(name, directory), 'utf8');
      const checksum = createHash('sha256').update(sql.replaceAll('\r\n', '\n')).digest('hex');
      const previous = await client.query('SELECT checksum FROM schema_migrations WHERE name = $1', [name]);
      if (previous.rowCount) {
        if (previous.rows[0].checksum !== checksum) throw new Error('Applied migration changed: ' + name);
        continue;
      }
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [name, checksum]);
      console.log('Applied', name);
    }
  });
  console.log('Database schema is current.');
} finally {
  await database().end();
}
