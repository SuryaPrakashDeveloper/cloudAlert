import type { PoolClient } from 'pg';
import { transaction } from '../database/connection.ts';

export async function runSlot(name: string, seconds: number, work: (client: PoolClient, slot: Date) => Promise<void>) {
  await transaction(async client => {
    const lock = await client.query(`
      SELECT pg_try_advisory_xact_lock(hashtext(current_schema()), hashtext($1)) AS acquired`, [name]);
    if (!lock.rows[0].acquired) return;
    const { rows: [timing] } = await client.query<{ slot: Date; last_slot: Date | null }>(`
      SELECT date_bin(make_interval(secs => $2), statement_timestamp(), 'epoch'::timestamptz) AS slot,
        (SELECT last_slot FROM worker_schedules WHERE name = $1) AS last_slot`, [name, seconds]);
    const previous = timing.last_slot?.getTime();
    const current = timing.slot.getTime();
    if (previous !== undefined && previous >= current) return;
    const interval = seconds * 1000;
    if (previous !== undefined && current - previous > interval) {
      await client.query(`
        INSERT INTO worker_schedule_gaps (schedule_name, first_slot, last_slot, missed_slots)
        VALUES ($1, $2, $3, $4)`, [name, new Date(previous + interval), new Date(current - interval),
        (current - previous) / interval - 1]);
    }
    await work(client, timing.slot);
    await client.query(`
      INSERT INTO worker_schedules (name, last_slot) VALUES ($1, $2)
      ON CONFLICT (name) DO UPDATE SET last_slot = EXCLUDED.last_slot`, [name, timing.slot]);
  });
}
