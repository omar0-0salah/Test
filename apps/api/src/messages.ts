/**
 * Helpers for the automated patient messages. Every message is bilingual: the English line
 * first, then the Arabic line underneath. Each line formats its own date/time in its locale.
 */

export const timeEn = (d: Date) =>
  d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
export const timeAr = (d: Date) =>
  d.toLocaleTimeString('ar-EG', { hour: 'numeric', minute: '2-digit', hour12: true });

export const dateEn = (d: Date) =>
  d.toLocaleDateString('en-US', { weekday: 'long', day: 'numeric', month: 'long' });
export const dateAr = (d: Date) =>
  d.toLocaleDateString('ar-EG', { weekday: 'long', day: 'numeric', month: 'long' });

/** Combine the English and Arabic lines into one message (English on top). */
export const bilingual = (en: string, ar: string) => `${en}\n${ar}`;
