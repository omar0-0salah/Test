/**
 * Channel-agnostic messaging. Phase 1 uses Console/Fake providers; Phase 2 adds a
 * TelegramProvider (grammY); WhatsApp later. Keeping everything behind this interface is
 * what makes the channel swap a contained change rather than a rewrite.
 */

export interface OutboundMessage {
  /** Channel-specific recipient address (e.g. Telegram chat id). */
  to: string;
  text: string;
  lang?: 'ar' | 'en';
}

export interface MessagingProvider {
  readonly name: string;
  send(message: OutboundMessage): Promise<void>;
}

/** Logs messages to stdout — used in Phase 1 where there is no real chat channel yet. */
export class ConsoleMessagingProvider implements MessagingProvider {
  readonly name = 'console';
  async send(message: OutboundMessage): Promise<void> {
    console.log(`[notify -> ${message.to}] ${message.text}`);
  }
}

/** Records messages in memory — used by tests to assert the anti-spam guarantee. */
export class FakeMessagingProvider implements MessagingProvider {
  readonly name = 'fake';
  readonly sent: OutboundMessage[] = [];
  async send(message: OutboundMessage): Promise<void> {
    this.sent.push(message);
  }
  clear(): void {
    this.sent.length = 0;
  }
}
