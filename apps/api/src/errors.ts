/**
 * Turns any thrown value into a structured, explainable error the secretary can read and
 * forward to us for diagnosis. The key fields are the JS error *type* (class name), a
 * human message, and a short reference timestamp so a screenshot is enough to find the
 * matching server log.
 */
export interface DescribedError {
  type: string;
  message: string;
  code?: string;
  where?: string;
  ref: string;
}

/** Friendly explanations for the Prisma error codes we are most likely to hit. */
const PRISMA_HINTS: Record<string, string> = {
  P2025: 'The record was not found — it may have already been deleted or changed.',
  P2002: 'That value already exists (a unique field would be duplicated).',
  P2003: 'A related record is missing (foreign key constraint).',
  P2000: 'A value is too long for its column.',
};

export function describeError(err: unknown, where?: string): DescribedError {
  const e = err as { constructor?: { name?: string }; message?: string; code?: string; __where?: string };
  const type = e?.constructor?.name ?? typeof err;
  let message = e?.message ?? String(err);
  const code = typeof e?.code === 'string' ? e.code : undefined;

  if (code && PRISMA_HINTS[code]) message = PRISMA_HINTS[code];

  return {
    type,
    message,
    code,
    where: e?.__where ?? where,
    ref: new Date().toISOString(),
  };
}

/**
 * Run an async operation, tagging any error with the operation name (the first tag wins).
 * This lets background tasks and services report *where* a failure happened, not just what.
 */
export async function withContext<T>(where: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const e = err as { __where?: string };
    if (e && typeof e === 'object' && !e.__where) e.__where = where;
    throw err;
  }
}

/** Build the one-line message we ask the secretary to copy to support. */
export function reportLine(d: DescribedError): string {
  return `Please send this to support → [${d.ref}] ${d.where ?? 'unknown'} — ${d.type}: ${d.message}`;
}
