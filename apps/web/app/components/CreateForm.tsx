'use client';

import { FormEvent, useRef, useState } from 'react';
import { asCreated, call, describe, text, type Created, type Described } from '../lib/api';
import { messages, parseStatus, requestTooLarge, validateJsonBody, validatePath } from '../lib/validation';
import { ErrorMessage, FieldError } from './ErrorMessage';

type Errors = { path?: string; status?: string; body?: string; form?: Described };

export function CreateForm({ onCreated, headingRef }: { onCreated: (created: Created) => void; headingRef?: React.RefObject<HTMLHeadingElement | null> }) {
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const lock = useRef(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const path = String(data.get('path') ?? '').trim();
    const status = parseStatus(String(data.get('status_code') ?? ''));
    const body = String(data.get('body') ?? '');
    const next: Errors = {};
    const pathError = validatePath(path);
    if (pathError) next.path = pathError;
    if ('error' in status) next.status = status.error;
    const bodyError = validateJsonBody(body);
    if (bodyError) next.body = bodyError;
    if (next.path || next.status || next.body) {
      setErrors(next);
      (form.querySelector(next.path ? '#path' : next.status ? '#status_code' : '#body') as HTMLElement | null)?.focus();
      return;
    }
    const payload = { name: String(data.get('name') ?? '').trim() || 'Untitled mock', method: String(data.get('method')), path, status_code: (status as { value: number }).value, content_type: 'application/json', body };
    if (requestTooLarge(payload)) {
      setErrors({ form: { message: messages.tooLarge } });
      return;
    }
    lock.current = true;
    setBusy(true);
    setErrors({});
    const outcome = await call('/api/v1/mocks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    lock.current = false;
    setBusy(false);
    if (!outcome.ok) {
      const described = describe('create', outcome.failure);
      setErrors(described.message === text.invalidPath ? { path: described.message } : described.message === text.invalidStatus ? { status: described.message } : { form: described });
      return;
    }
    const created = asCreated(outcome.value);
    if (!created) {
      setErrors({ form: { message: text.fallback } });
      return;
    }
    onCreated(created);
  }

  return <form onSubmit={submit} noValidate aria-busy={busy}>
    <div className="form-heading"><div><span className="form-kicker">Step 1</span><h3 id="step-1-heading" tabIndex={-1} ref={headingRef}>Configure your mock</h3></div><span className="expiry-note">24h disposable by default</span></div>
    <div className="form-grid"><div><label htmlFor="name">Mock name</label><input id="name" name="name" defaultValue="Checkout session" required /></div><div><label htmlFor="method">Method</label><select id="method" name="method" defaultValue="GET"><option>GET</option><option>POST</option><option>PUT</option><option>PATCH</option><option>DELETE</option></select></div></div>
    <label htmlFor="path">Path</label>
    <input id="path" name="path" defaultValue="/checkout/session" required aria-invalid={errors.path ? true : undefined} aria-describedby={errors.path ? 'path-error' : undefined} />
    <FieldError id="path-error" message={errors.path} />
    <div className="form-grid"><div><label htmlFor="status_code">Status code</label><input id="status_code" name="status_code" inputMode="numeric" defaultValue="200" required aria-invalid={errors.status ? true : undefined} aria-describedby={errors.status ? 'status-error' : undefined} /><FieldError id="status-error" message={errors.status} /></div><div><label htmlFor="content-type">Content type</label><input id="content-type" value="application/json" readOnly /></div></div>
    <label htmlFor="body">JSON response body</label>
    <textarea id="body" name="body" defaultValue={'{"session_id":"sess_demo_123","status":"ready","total":4999,"currency":"IDR"}'} aria-invalid={errors.body ? true : undefined} aria-describedby={errors.body ? 'body-error' : undefined} />
    <FieldError id="body-error" message={errors.body} />
    <button className="button primary" type="submit" disabled={busy}>{busy ? 'Creating mock…' : <>Create disposable mock <span>→</span></>}</button>
    <ErrorMessage error={errors.form ?? null} />
  </form>;
}
