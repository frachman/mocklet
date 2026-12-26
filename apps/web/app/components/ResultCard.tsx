'use client';

import { FormEvent, useEffect, useRef, useState } from 'react';
import { apiOrigin, asRoute, call, describe, text, type ActiveMock, type Described, type Route } from '../lib/api';
import { curlCommand, routeUrl } from '../lib/curl';
import { formatExpiry } from '../lib/format';
import { MAX_ROUTES, messages, parseStatus, requestTooLarge, validateJsonBody, validatePath } from '../lib/validation';
import { ConfirmPanel } from './ConfirmPanel';
import { CopyButton } from './CopyButton';
import { ErrorMessage, FieldError } from './ErrorMessage';

type AddErrors = { path?: string; status?: string; body?: string; form?: Described };
type Props = {
  mock: ActiveMock;
  routes: Route[] | null;
  routesError: string | null;
  storageBlocked: boolean;
  focusSignal: number;
  onRetryRoutes: () => void;
  onRoutesChanged: (routes: Route[]) => void;
  onRefresh: () => Promise<void>;
  onUnauthorized: () => void;
  onCreateAnother: () => void;
};

export function ResultCard({ mock, routes, routesError, storageBlocked, focusSignal, onRetryRoutes, onRoutesChanged, onRefresh, onUnauthorized, onCreateAnother }: Props) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [adding, setAdding] = useState(false);
  const [addErrors, setAddErrors] = useState<AddErrors>({});
  const [added, setAdded] = useState<Route | null>(null);
  const [confirming, setConfirming] = useState(false);
  const anotherButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const lock = useRef(false);
  const pathRef = useRef<HTMLInputElement>(null);
  const baseUrl = `${apiOrigin}/m/${mock.key}`;
  const first = routes?.[0];
  const full = routes !== null && routes.length >= MAX_ROUTES;

  // The button only exists again after "Keep current mock" or Escape has rendered, so focus it from an effect.
  useEffect(() => {
    if (confirming || !returnFocus.current) return;
    returnFocus.current = false;
    anotherButton.current?.focus();
  }, [confirming]);

  // A new mock was just created: bring the card into view and move focus to its heading. A reload restores silently.
  useEffect(() => {
    if (focusSignal === 0) return;
    const heading = headingRef.current;
    if (!heading) return;
    heading.focus({ preventScroll: true });
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    (heading.closest('section') ?? heading).scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  }, [focusSignal]);

  async function addRoute(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current || routes === null) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const path = String(data.get('path') ?? '').trim();
    const status = parseStatus(String(data.get('status_code') ?? ''));
    const body = String(data.get('body') ?? '');
    const next: AddErrors = {};
    const pathError = validatePath(path);
    if (pathError) next.path = pathError;
    if ('error' in status) next.status = status.error;
    const bodyError = validateJsonBody(body);
    if (bodyError) next.body = bodyError;
    if (next.path || next.status || next.body) {
      setAddErrors(next);
      (form.querySelector(next.path ? '#add-path' : next.status ? '#add-status' : '#add-body') as HTMLElement | null)?.focus();
      return;
    }
    const payload = { name: 'endpoint', method: String(data.get('method')), path, status_code: (status as { value: number }).value, content_type: 'application/json', body };
    if (requestTooLarge(payload)) {
      setAddErrors({ form: { message: messages.tooLarge } });
      return;
    }
    lock.current = true;
    setAdding(true);
    setAddErrors({});
    setAdded(null);
    const outcome = await call(`/api/v1/mocks/${mock.key}/endpoints`, { method: 'POST', token: mock.token, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    if (!outcome.ok) {
      const described = describe('add', outcome.failure);
      if (described.unauthorized) {
        lock.current = false;
        setAdding(false);
        onUnauthorized();
        return;
      }
      if (described.routeLimit || described.duplicate) await onRefresh();
      lock.current = false;
      setAdding(false);
      setAddErrors(described.message === text.invalidPath ? { path: described.message } : described.message === text.invalidStatus ? { status: described.message } : { form: described });
      return;
    }
    const route = asRoute(outcome.value);
    if (route && routes) onRoutesChanged([...routes, route]);
    await onRefresh();
    lock.current = false;
    setAdding(false);
    if (route) setAdded(route);
    if (pathRef.current) {
      pathRef.current.value = '';
      pathRef.current.focus();
    }
  }

  return <section className="result" aria-labelledby="result-heading">
    <div className="result-heading"><span className="success-icon" aria-hidden="true">✓</span><h3 id="result-heading" tabIndex={-1} ref={headingRef}>Your mock API is ready</h3></div>

    <p className="result-label" id="public-url-label">Public URL</p>
    <div className="value-row"><code aria-labelledby="public-url-label">{baseUrl}</code><CopyButton value={baseUrl} label="Copy URL" /></div>

    <p className="result-label" id="token-label">Management token</p>
    <div className="value-row"><code aria-labelledby="token-label">{mock.token}</code><CopyButton value={mock.token} label="Copy token" /></div>
    <p className="note">Lets you change this mock. Keep it private. It is saved in this browser until the mock expires.</p>
    {storageBlocked && <p className="warning" role="alert">This browser blocks local storage. Copy the token now, because it will be lost when the page reloads.</p>}
    <p className="expires">Expires <time dateTime={mock.expiresAt}>{formatExpiry(mock.expiresAt)}</time></p>

    {first && <>
      <p className="result-label" id="curl-label">cURL example</p>
      <div className="value-row stacked"><pre aria-labelledby="curl-label" tabIndex={0}><code>{curlCommand(first.method, routeUrl(apiOrigin, mock.key, first.path))}</code></pre><CopyButton value={curlCommand(first.method, routeUrl(apiOrigin, mock.key, first.path))} label="Copy cURL" /></div>
    </>}

    <h4 className="routes-heading">Routes</h4>
    {routes === null && !routesError && <p className="note" role="status">Loading routes…</p>}
    {routesError && <div className="error" role="alert"><p>{routesError}</p><button type="button" className="button secondary" onClick={onRetryRoutes}>Retry</button></div>}
    {routes !== null && <>
      <p className="route-count" aria-live="polite">{routes.length} of {MAX_ROUTES} routes used</p>
      <ul className="route-list">{routes.map((route, index) => {
        const url = routeUrl(apiOrigin, mock.key, route.path);
        return <li key={route.id ?? `${route.method}-${route.path}-${index}`}>
          <div className="route-line"><span className="method">{route.method}</span><span className="path">{route.path}</span><span className="status">{route.status_code}</span></div>
          <div className="value-row"><code>{url}</code><CopyButton value={url} label="Copy URL" accessibleName={`Copy URL for ${route.method} ${route.path}`} /></div>
        </li>;
      })}</ul>
    </>}

    {routes !== null && (full
      ? <p className="limit" role="status">This mock has reached its {MAX_ROUTES}-route limit. Create another mock to add more.</p>
      : <form onSubmit={addRoute} className="add-form" noValidate aria-busy={adding}>
          <div className="form-heading"><div><span className="form-kicker">Step 2</span><h3>Add another route</h3></div></div>
          <div className="form-grid"><div><label htmlFor="add-method">Method</label><select id="add-method" name="method" defaultValue="GET"><option>GET</option><option>POST</option><option>PUT</option><option>PATCH</option><option>DELETE</option></select></div><div><label htmlFor="add-path">Path</label><input id="add-path" name="path" defaultValue="/health" required ref={pathRef} aria-invalid={addErrors.path ? true : undefined} aria-describedby={addErrors.path ? 'add-path-error' : undefined} /><FieldError id="add-path-error" message={addErrors.path} /></div></div>
          <label htmlFor="add-status">Status code</label>
          <input id="add-status" name="status_code" inputMode="numeric" defaultValue="200" required aria-invalid={addErrors.status ? true : undefined} aria-describedby={addErrors.status ? 'add-status-error' : undefined} />
          <FieldError id="add-status-error" message={addErrors.status} />
          <label htmlFor="add-body">Response body</label>
          <textarea id="add-body" name="body" defaultValue={'{"ok":true}'} aria-invalid={addErrors.body ? true : undefined} aria-describedby={addErrors.body ? 'add-body-error' : undefined} />
          <FieldError id="add-body-error" message={addErrors.body} />
          <button className="button secondary" type="submit" disabled={adding}>{adding ? 'Adding route…' : 'Add route'}</button>
          <ErrorMessage error={addErrors.form ?? null} />
          {added && <div className="added" role="status">
            <p className="success-message">{added.method} {added.path} added.</p>
            <div className="value-row"><code>{routeUrl(apiOrigin, mock.key, added.path)}</code><CopyButton value={routeUrl(apiOrigin, mock.key, added.path)} label="Copy URL" accessibleName={`Copy URL for ${added.method} ${added.path}`} /></div>
          </div>}
        </form>)}

    <div className="another">
      {confirming
        ? <ConfirmPanel onKeep={() => { returnFocus.current = true; setConfirming(false); }} onConfirm={() => { setConfirming(false); onCreateAnother(); }} />
        : <button type="button" className="button secondary" ref={anotherButton} onClick={() => setConfirming(true)}>Create another mock</button>}
    </div>
  </section>;
}
