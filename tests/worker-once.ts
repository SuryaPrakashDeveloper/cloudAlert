import { runOnce } from '../src/worker/index.ts';
import { endDatabase } from '../src/database/connection.ts';

try {
  await runOnce({ send: async message => 'test-' + message.key });
} finally { await endDatabase(); }
