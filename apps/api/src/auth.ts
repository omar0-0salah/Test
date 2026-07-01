import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { prisma } from '@clinic/db';

/** Verify a password against a stored `salt:hash` (matches the seed's hashing). */
export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  const computed = scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return computed.length === expected.length && timingSafeEqual(computed, expected);
}

/** In-memory bearer tokens. Fine for a single-server v1; swap for JWT/session store later. */
export interface AuthUser {
  userId: string;
  role: string;
  name: string;
  email: string;
}
const tokens = new Map<string, AuthUser>();

export async function login(email: string, password: string) {
  const user = await prisma.portalUser.findUnique({ where: { email } });
  if (!user || !verifyPassword(password, user.passwordHash)) return null;
  const token = randomBytes(24).toString('hex');
  tokens.set(token, { userId: user.id, role: user.role, name: user.name, email: user.email });
  return { token, name: user.name, role: user.role };
}

export function resolveToken(token: string | undefined) {
  if (!token) return null;
  return tokens.get(token) ?? null;
}
