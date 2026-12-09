import { setTimeout as delay } from 'node:timers/promises';
import { endDatabase } from '../database/connection.ts';
import { claimDueJob, complete, perform, retry, scheduleWorkspaceCheck } from '../modules/jobs/queue.ts';
import { checkHealth, checkSilence } from './monitoring.ts';
import { runSlot } from './schedule.ts';
import { processOutbox } from '../modules/notifications/outbox.ts';
import type { EmailProvider } from '../modules/notifications/provider.ts';

const shutdown = new AbortController();

async function processJob() {
  const job = await claimDueJob();
  if (!job) return;
  try {
    const result = await perform(job);
    if (await complete(job, result)) console.log('Completed', job.job_type, '#' + job.id, result);
  } catch (error) {
    await retry(job, error instanceof Error ? error.message : 'Job execution failed');
    throw error;
  }
}

async function repeat(name: string, milliseconds: number, work: () => Promise<void>) {
  while (!shutdown.signal.aborted) {
    try { await work(); }
    catch (error) { console.error(name, error instanceof Error ? error.message : 'Cycle failed'); }
    const untilBoundary = milliseconds - Date.now() % milliseconds;
    try { await delay(untilBoundary, undefined, { signal: shutdown.signal }); }
    catch (error) { if (!shutdown.signal.aborted) throw error; }
  }
}

const health = () => runSlot('health_check', 10, checkHealth);
const silence = () => runSlot('heartbeat_silence', 10, checkSilence);
export async function runOnce(provider?: EmailProvider) {
  await Promise.all([scheduleWorkspaceCheck(), health(), silence()]);
  await processJob();
  await processOutbox(provider);
}

if (import.meta.main) {
  process.on('SIGINT', () => shutdown.abort());
  process.on('SIGTERM', () => shutdown.abort());
  try {
    if (process.argv.includes('--once')) await runOnce();
    else await Promise.all([
      repeat('Workspace schedule', 60000, scheduleWorkspaceCheck),
      repeat('Health check', 10000, health),
      repeat('Silence check', 10000, silence),
      repeat('Job dispatch', 1500, processJob),
      repeat('Email dispatch', 2500, processOutbox),
    ]);
  } finally { await endDatabase(); }
}
