import assert from "node:assert/strict";
import test from "node:test";
import { parseStoredMock, serializeMock } from "../../app/lib/storage";

const key = "0123456789abcdef01234567";
const token = "A".repeat(43);
const future = "2099-01-01T00:00:00.123456Z";
const now = Date.parse("2026-12-26T00:00:00Z");

test("stored mock: only a valid, unexpired entry is accepted", () => {
  const good = serializeMock({ key, token, expiresAt: future });
  assert.deepEqual(parseStoredMock(good, now), { key, token, expiresAt: future });
  assert.equal(parseStoredMock(null, now), null);
  const bad: unknown[] = [
    "not json", "null", "[]", "42", '"x"',
    { v: 2, key, token, expiresAt: future },
    { key, token, expiresAt: future },
    { v: 1, key: "short", token, expiresAt: future },
    { v: 1, key: key.toUpperCase(), token, expiresAt: future },
    { v: 1, key, token: "<script>alert(1)</script>".padEnd(43, "x"), expiresAt: future },
    { v: 1, key, token: "A".repeat(42), expiresAt: future },
    { v: 1, key, token: 5, expiresAt: future },
    { v: 1, key, token, expiresAt: "soon" },
    { v: 1, key, token, expiresAt: 1 },
    { v: 1, key, token, expiresAt: "2020-01-01T00:00:00Z" },
    { v: 1, key: { toString: () => key }, token, expiresAt: future },
  ];
  for (const value of bad) assert.equal(parseStoredMock(typeof value === "string" ? value : JSON.stringify(value), now), null, JSON.stringify(value));
});

test("a stored mock is rewritten with only the four known fields", () => {
  const extra = JSON.stringify({ v: 1, key, token, expiresAt: future, url: "javascript:alert(1)", evil: "<img src=x onerror=alert(1)>" });
  const parsed = parseStoredMock(extra, now);
  assert.deepEqual(Object.keys(parsed ?? {}).sort(), ["expiresAt", "key", "token"]);
});

