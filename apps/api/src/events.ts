import { EventEmitter } from 'node:events';

/**
 * Tiny in-process pub/sub for live updates. Each portal action (or scheduler tick) calls
 * `publish(sessionId)`; SSE connections for that session re-push the board to clients.
 */
const emitter = new EventEmitter();
emitter.setMaxListeners(0);

const channel = (sessionId: string) => `session:${sessionId}`;

export function publish(sessionId: string): void {
  emitter.emit(channel(sessionId));
}

export function subscribe(sessionId: string, listener: () => void): () => void {
  emitter.on(channel(sessionId), listener);
  return () => emitter.off(channel(sessionId), listener);
}
