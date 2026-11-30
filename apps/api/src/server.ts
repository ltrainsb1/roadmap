import { shutdownTracing } from '@roadmap/telemetry';
import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';
import { connectDb } from './db/client.ts';
import { ensureIndexes } from './db/indexes.ts';
import { gracefulShutdown } from './shutdown.ts';

const config = loadConfig(process.env);
const { client, db } = await connectDb(config.mongoUri, config.mongoDb);
await ensureIndexes(db);
const app = await buildApp({ config, db });

// Compose stops the container with SIGTERM; finish the requests in flight, then close MongoDB. 60 s is the longest
// request (a PDF), and the Compose stop_grace_period is above it. Tracing stops last, so the spans of those
// requests are sent (it gives up after 5 s).
const stop = gracefulShutdown({
  app,
  closers: [() => client.close(), shutdownTracing],
  timeoutMs: 60_000,
  exit: (code) => process.exit(code),
  log: (msg) => app.log.info(msg),
});
process.on('SIGTERM', stop);
process.on('SIGINT', stop);

await app.listen({ port: config.port, host: '0.0.0.0' });
