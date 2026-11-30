import { setTimeout as delay } from 'node:timers/promises';
import { database } from '../database/connection.ts';
import { claimDueJob, complete, perform, retry, scheduleWorkspaceCheck } from '../modules/jobs/queue.ts';

const once = process.argv.includes('--once');
let stopping = false;
let nextScheduleCheck = 0;
process.on('SIGINT', () => { stopping = true; });
process.on('SIGTERM', () => { stopping = true; });

async function tick() {
  if (Date.now() >= nextScheduleCheck) {
    await scheduleWorkspaceCheck();
    nextScheduleCheck = Date.now() + 5000;
  }
  const job = await claimDueJob();
  if (!job) return false;
  try {
    const result = await perform(job);
    if (await complete(job, result)) console.log('Completed', job.job_type, '#' + job.id, result);
  } catch (error) {
    await retry(job, error instanceof Error ? error.message : 'Job execution failed');
    if (once) throw error;
  }
  return true;
}

try {
  do {
    let worked = false;
    try { worked = await tick(); }
    catch (error) {
      if (once) throw error;
      console.error('Worker cycle failed:', error instanceof Error ? error.message : 'unknown reason');
    }
    if (!worked && !once && !stopping) await delay(1500);
  } while (!once && !stopping);
} finally {
  await database().end();
}
