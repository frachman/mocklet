// Browser-side checks that mirror what the API accepts (apps/api/internal/mocklet/handler.go), so the user
// gets a message next to the field instead of a raw API answer. The API stays the authority.

export const MAX_ROUTES = 5;
export const MAX_REQUEST_BYTES = 64 * 1024;
export const MAX_CONTRACT_BYTES = 256 * 1024;

export const messages = {
  invalidJson: 'This is not valid JSON. Check for missing quotes, commas, or brackets.',
  invalidPath: 'Start the path with / and add a name, without spaces, ? or #. For example /checkout/session.',
  invalidStatus: 'Use a status code from 100 to 599.',
  tooLarge: 'This request is too large. Keep it under 64 KiB.',
  contractTooLarge: 'This contract is too large. Keep it under 256 KiB.',
} as const;

// Same character set as pathPattern in handler.go: at least one character after the leading slash.
const pathPattern = /^\/[A-Za-z0-9._~!$&'()*+,;=:@%{}\-/]+$/;

export function utf8Length(value: string): number {
  return new TextEncoder().encode(value).length;
}

export function validatePath(path: string): string | null {
  return pathPattern.test(path) ? null : messages.invalidPath;
}

/** Returns the status code, or an error message. The API silently turns 0 into 200 and rejects fractions, so be strict here. */
export function parseStatus(raw: string): { value: number } | { error: string } {
  const text = raw.trim();
  if (!/^\d{1,3}$/.test(text)) return { error: messages.invalidStatus };
  const value = Number(text);
  return value >= 100 && value <= 599 ? { value } : { error: messages.invalidStatus };
}

/** An empty body is allowed (for example status 204). Anything else must parse as JSON. */
export function validateJsonBody(body: string): string | null {
  if (body.trim() === '') return null;
  try {
    JSON.parse(body);
    return null;
  } catch {
    return messages.invalidJson;
  }
}

export function requestTooLarge(payload: unknown): boolean {
  return utf8Length(JSON.stringify(payload)) > MAX_REQUEST_BYTES;
}

export function contractTooLarge(document: string): boolean {
  return utf8Length(document) > MAX_CONTRACT_BYTES;
}
