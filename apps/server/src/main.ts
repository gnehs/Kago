import "./config/threadpool.js";
import type { FastifyInstance } from "fastify";
import { loadEnv } from "./config/env.js";
import { buildApp } from "./app.js";
import { logger } from "./lib/logger.js";

/** How long requests under way may go on once the server is asked to stop. What is still going then, such as a long download, is cut off. */
const requestsMs = 3000;
/** When the server ends come what may: Docker kills it ten seconds after asking. */
const deadlineMs = 9000;

let app: FastifyInstance | null = null;
let stopping = false;

// The server is the first process of its container, which a signal nobody listens for does not end.
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => void stop(signal));

async function stop(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  logger.info(`${signal} received; stopping`);
  setTimeout(() => process.exit(1), deadlineMs).unref();
  setTimeout(() => app?.server.closeAllConnections(), requestsMs).unref();
  try {
    await app?.close();
    // Ends by itself once a request that was cut off has cleared away what it was writing, and soon if anything lingers.
    setTimeout(() => process.exit(0), 1000).unref();
  } catch (error) {
    logger.error("the server did not stop cleanly", error);
    process.exit(1);
  }
}

const env = loadEnv();
app = await buildApp(env);
await app.listen({ host: "0.0.0.0", port: env.port });
logger.info(`Kago listening on http://0.0.0.0:${env.port}`);
