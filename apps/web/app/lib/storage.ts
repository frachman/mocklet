// The active mock is kept in localStorage so it survives a reload. Only the public key, the management token and the
// expiry are stored; URLs are rebuilt from them. Everything read back is validated, and invalid or expired entries are dropped.

export const STORAGE_KEY = 'mocklet.activeMock';

import type { ActiveMock } from './api';

export type { ActiveMock };

const keyPattern = /^[0-9a-f]{24}$/; // 12 random bytes, hex (repository.go)
const tokenPattern = /^[A-Za-z0-9_-]{43}$/; // 32 random bytes, base64url without padding (handler.go randomToken)
const isoPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;

export function isValidMock(value: { key: unknown; token: unknown; expiresAt: unknown }, now: number): value is ActiveMock {
  if (typeof value.key !== 'string' || !keyPattern.test(value.key)) return false;
  if (typeof value.token !== 'string' || !tokenPattern.test(value.token)) return false;
  if (typeof value.expiresAt !== 'string' || !isoPattern.test(value.expiresAt)) return false;
  const expires = Date.parse(value.expiresAt);
  return Number.isFinite(expires) && expires > now;
}

export function parseStoredMock(raw: string | null, now: number): ActiveMock | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Record<string, unknown> | null;
    if (!value || typeof value !== 'object' || Array.isArray(value) || value.v !== 1) return null;
    const candidate = { key: value.key, token: value.token, expiresAt: value.expiresAt };
    return isValidMock(candidate, now) ? { key: candidate.key, token: candidate.token, expiresAt: candidate.expiresAt } : null;
  } catch {
    return null;
  }
}

export function serializeMock(mock: ActiveMock): string {
  return JSON.stringify({ v: 1, key: mock.key, token: mock.token, expiresAt: mock.expiresAt });
}

/** Result of reading storage: the mock, nothing stored, or storage blocked by the browser. */
export function loadMock(now = Date.now()): { mock: ActiveMock | null; blocked: boolean } {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const mock = parseStoredMock(raw, now);
    if (raw !== null && !mock) window.localStorage.removeItem(STORAGE_KEY);
    return { mock, blocked: false };
  } catch {
    return { mock: null, blocked: true };
  }
}

/** Returns false when the browser blocks storage. */
export function saveMock(mock: ActiveMock): boolean {
  try {
    window.localStorage.setItem(STORAGE_KEY, serializeMock(mock));
    return true;
  } catch {
    return false;
  }
}

export function forgetMock(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing stored if storage is blocked.
  }
}
