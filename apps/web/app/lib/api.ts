import { MAX_ROUTES } from './validation';

export const apiOrigin = process.env.NEXT_PUBLIC_API_ORIGIN ?? 'http://localhost:8080';

export type Route = { id?: string; method: string; path: string; status_code: number; body?: string; content_type?: string };
export type ActiveMock = { key: string; token: string; expiresAt: string };
export type Failure = { kind: 'network' } | { kind: 'http'; status: number; text: string };
export type Outcome = { ok: true; value: unknown } | { ok: false; failure: Failure };

/** Never throws: network failures and unreadable answers come back as a Failure. */
export async function call(path: string, init: RequestInit & { token?: string } = {}): Promise<Outcome> {
  const { token, headers, ...rest } = init;
  const merged: Record<string, string> = { ...(headers as Record<string, string> | undefined) };
  if (token) merged['X-Management-Token'] = token;
  let response: Response;
  try {
    response = await fetch(`${apiOrigin}${path}`, { ...rest, headers: merged });
  } catch {
    return { ok: false, failure: { kind: 'network' } };
  }
  let text = '';
  try {
    text = await response.text();
  } catch {
    return { ok: false, failure: { kind: 'network' } };
  }
  if (!response.ok) return { ok: false, failure: { kind: 'http', status: response.status, text: text.slice(0, 600) } };
  try {
    return { ok: true, value: text === '' ? null : JSON.parse(text) };
  } catch {
    return { ok: false, failure: { kind: 'http', status: 502, text: '' } };
  }
}

export type Context = 'create' | 'add' | 'preview' | 'import' | 'load';
export type Described = { message: string; technical?: string; unauthorized?: boolean; routeLimit?: boolean; duplicate?: boolean };

export const text = {
  network: 'We could not reach Mocklet. Check your connection and try again.',
  server: 'Something went wrong on our side. Try again.',
  unauthorized: 'This mock has expired or its token is no longer valid. Create a new mock to continue.',
  tooMany: 'Too many requests. Wait a minute, then try again.',
  duplicate: 'This mock already has a route with that method and path.',
  routeLimit: `This mock has reached its ${MAX_ROUTES}-route limit. Create another mock to add more.`,
  unreadable: 'We could not read this contract. Check that it is a valid OpenAPI 3.x document.',
  tooManyRoutes: `This contract has more than ${MAX_ROUTES} routes. Remove some routes and try again.`,
  noResponses: 'We found no supported responses in this contract.',
  unsupportedType: 'This contract uses a response type that Mocklet does not support.',
  contractTooLarge: 'This contract is too large. Keep it under 256 KiB.',
  fallback: 'We could not complete this request. Check the details and try again.',
  invalidPath: 'Start the path with / and add a name, without spaces, ? or #. For example /checkout/session.',
  invalidStatus: 'Use a status code from 100 to 599.',
};

/** Turns an API failure into text for the person at the screen. The original API message only goes into technical details. */
export function describe(context: Context, failure: Failure): Described {
  if (failure.kind === 'network') return { message: text.network };
  const { status } = failure;
  const raw = failure.text.trim();
  if (status === 401) return { message: text.unauthorized, unauthorized: true };
  if (status === 429) return { message: text.tooMany };
  if (status >= 500) return { message: text.server };
  if (status === 409 && context === 'add') {
    return /limit/i.test(raw) ? { message: text.routeLimit, routeLimit: true } : { message: text.duplicate, duplicate: true };
  }
  if (status === 400) {
    if (context === 'preview') {
      if (/limited to 256 KiB/i.test(raw)) return { message: text.contractTooLarge };
      if (/limited to \d+ endpoints/i.test(raw)) return { message: text.tooManyRoutes };
      if (/no supported response routes/i.test(raw)) return { message: text.noResponses };
      if (/^invalid OpenAPI document|^OpenAPI validation failed/.test(raw)) return { message: text.unreadable, technical: raw };
    }
    if (context === 'import') {
      if (/content_type is not allowed/i.test(raw)) return { message: text.unsupportedType, technical: raw };
      if (/endpoints must contain/i.test(raw)) return { message: text.tooManyRoutes };
    }
    if (context === 'create' || context === 'add') {
      if (/^path must be/i.test(raw)) return { message: text.invalidPath };
      if (/^status_code must be/i.test(raw)) return { message: text.invalidStatus };
    }
  }
  return { message: text.fallback, technical: raw && !/<[a-z!][^>]*>/i.test(raw) ? raw : undefined };
}

/** Shape checks for what the API returns, so unexpected answers never reach state or storage. */
export function asRoute(value: unknown): Route | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (typeof v.method !== 'string' || typeof v.path !== 'string' || typeof v.status_code !== 'number') return null;
  return { id: typeof v.id === 'string' ? v.id : undefined, method: v.method, path: v.path, status_code: v.status_code };
}

export function asRoutes(value: unknown): Route[] | null {
  if (!Array.isArray(value)) return null;
  const routes = value.map(asRoute);
  return routes.every((route): route is Route => route !== null) ? routes : null;
}

export type Created = { key: string; token: string; expiresAt: string; routes: Route[] };

export function asCreated(value: unknown): Created | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (typeof v.public_key !== 'string' || typeof v.management_token !== 'string' || typeof v.expires_at !== 'string') return null;
  const routes = v.endpoints !== undefined ? asRoutes(v.endpoints) : asRoutes([v.endpoint]);
  if (!routes) return null;
  return { key: v.public_key, token: v.management_token, expiresAt: v.expires_at, routes };
}
