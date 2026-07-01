import Fastify, { FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import { MessagingProvider } from '@clinic/messaging';
import { registerRoutes } from './routes.js';
import { registerMedicalRoutes } from './medicalRoutes.js';
import { DocumentStorage, LocalDiskStorage } from './storage.js';
import { describeError, reportLine } from './errors.js';

/** Build the Fastify app without listening — used by both `main` and integration tests. */
export async function buildServer(
  provider: MessagingProvider,
  storage: DocumentStorage = new LocalDiskStorage(),
): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  await app.register(cors, { origin: true });
  // Patient document uploads (photos/PDFs); 10 MB cap enforced per-file in the route too.
  await app.register(multipart, { limits: { fileSize: 10 * 1024 * 1024 } });

  // Tolerate empty JSON bodies: many portal actions (Arrive/Start/Resume/Cancel) are POSTs
  // with no payload. The default parser rejects these with FST_ERR_CTP_EMPTY_JSON_BODY (400).
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    if (body === '' || body == null) return done(null, {});
    try {
      done(null, JSON.parse(body as string));
    } catch (err) {
      (err as { statusCode?: number }).statusCode = 400;
      done(err as Error, undefined);
    }
  });

  // Single place that turns every thrown error into an explainable, reportable response.
  app.setErrorHandler((error, req, reply) => {
    const where = `${req.method} ${req.url}`;
    const described = describeError(error, where);
    // Full detail to the server log (stack included) keyed by the same reference.
    console.error(`[ERROR ${described.ref}] ${where} -> ${described.type}: ${described.message}`, error);

    const status =
      typeof (error as { statusCode?: number }).statusCode === 'number' &&
      (error as { statusCode: number }).statusCode >= 400
        ? (error as { statusCode: number }).statusCode
        : 500;

    reply.code(status).send({
      error: `${described.type}: ${described.message}`,
      type: described.type,
      code: described.code,
      where: described.where,
      ref: described.ref,
      report: reportLine(described),
    });
  });

  registerRoutes(app, provider);
  registerMedicalRoutes(app, storage);
  return app;
}
