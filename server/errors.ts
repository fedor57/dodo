// Errors that carry the HTTP status to answer with, and what a client is told about any error.

/** An error the client caused (or may see): its status and message go back as they are. */
export class HttpError extends Error {
  status: number;
  constructor(status: number, msg: string) { super(msg); this.status = status; }
}

/** Throw an HttpError. Typed `never`, so it fits in expressions: `x || fail(400, '...')`. */
export function fail(status: number, msg: string): never { throw new HttpError(status, msg); }

/** Any thrown error: HttpError, or another error that may carry a status (OAuth errors do). */
type StatusError = Error & { status?: number };

/** The status and message to answer with. A 4xx keeps its message; anything else is logged
 * here and reported as a generic server error, so internals never reach the client. */
export function errorReply(e: unknown): { status: number; message: string } {
  const err = e as StatusError;
  if (!err.status || err.status >= 500) console.error(e);
  return { status: err.status || 500, message: err.status && err.status < 500 ? err.message : 'Server error (see the server log)' };
}
