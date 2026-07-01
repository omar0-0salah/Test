import 'dotenv/config';
import { ConsoleMessagingProvider } from '@clinic/messaging';
import { buildServer } from './server.js';
import { startScheduler } from './scheduler.js';

const PORT = Number(process.env.PORT ?? 3001);

async function main() {
  const provider = new ConsoleMessagingProvider();
  const app = await buildServer(provider);
  const stopScheduler = startScheduler(provider);

  await app.listen({ port: PORT, host: '0.0.0.0' });
  console.log(`API listening on http://localhost:${PORT}`);

  const shutdown = async () => {
    stopScheduler();
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((e) => {
  console.error('[FATAL] API failed to start:', e instanceof Error ? `${e.name}: ${e.message}` : e, e);
  process.exit(1);
});

// Last-resort guards so an unexpected async error is logged explainably, not silently lost.
process.on('unhandledRejection', (reason) => {
  console.error('[UNHANDLED REJECTION]', reason instanceof Error ? `${reason.name}: ${reason.message}` : reason, reason);
});
process.on('uncaughtException', (err) => {
  console.error('[UNCAUGHT EXCEPTION]', `${err.name}: ${err.message}`, err);
});
