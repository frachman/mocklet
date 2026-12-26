'use client';

import { FormEvent, useEffect, useRef, useState } from 'react';
import { asCreated, call, describe, text, type Created, type Described } from '../lib/api';
import { contractTooLarge } from '../lib/validation';
import { ConfirmPanel } from './ConfirmPanel';
import { ErrorMessage } from './ErrorMessage';

type PreviewResponse = { status_code: number; body: string };
type PreviewEndpoint = { method: string; path: string; status_code: number; body: string; scenarios?: PreviewResponse[] } & Record<string, unknown>;

const placeholder = 'openapi: 3.0.3\ninfo:\n  title: Checkout\n  version: 1.0.0\npaths: {}';
const IMPORT_LIMIT = 256 * 1024;

function asPreview(value: unknown): PreviewEndpoint[] | null {
  const endpoints = value && typeof value === 'object' ? (value as { endpoints?: unknown }).endpoints : null;
  if (!Array.isArray(endpoints) || endpoints.length === 0) return null;
  const ok = endpoints.every(item => item && typeof item === 'object' && typeof item.method === 'string' && typeof item.path === 'string' && typeof item.status_code === 'number' && typeof item.body === 'string');
  return ok ? (endpoints as PreviewEndpoint[]) : null;
}

function pretty(body: string): string {
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return body;
  }
}

export function ImportSection({ hasActiveMock, onCreated }: { hasActiveMock: boolean; onCreated: (created: Created) => void }) {
  const [document, setDocument] = useState('');
  const [preview, setPreview] = useState<PreviewEndpoint[] | null>(null);
  const [reading, setReading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [previewError, setPreviewError] = useState<Described | null>(null);
  const [importError, setImportError] = useState<Described | null>(null);
  const [confirming, setConfirming] = useState(false);
  const lock = useRef({ preview: false, import: false });
  const importButton = useRef<HTMLButtonElement>(null);
  const previewRef = useRef<HTMLElement>(null);
  const returnFocus = useRef(false);

  // The import button only exists again after "Keep current mock" or Escape has rendered, so focus it from an effect.
  useEffect(() => {
    if (confirming || !returnFocus.current) return;
    returnFocus.current = false;
    importButton.current?.focus();
  }, [confirming]);

  // A new preview often lands below the fold. Scroll it into view without moving focus; typing clears the preview, so it never scrolls again.
  useEffect(() => {
    const section = previewRef.current;
    if (!preview || !section) return;
    const behavior: ScrollBehavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
    if (section.getBoundingClientRect().height <= window.innerHeight) section.scrollIntoView({ behavior, block: 'nearest' });
    else section.querySelector('h3')?.scrollIntoView({ behavior, block: 'start' });
  }, [preview]);

  function change(value: string) {
    setDocument(value);
    // A preview belongs to the document it was read from.
    setPreview(null);
    setPreviewError(null);
    setImportError(null);
    setConfirming(false);
  }

  async function previewContract(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current.preview) return;
    setPreview(null);
    setImportError(null);
    setConfirming(false);
    if (contractTooLarge(document)) {
      setPreviewError({ message: text.contractTooLarge });
      return;
    }
    lock.current.preview = true;
    setReading(true);
    setPreviewError(null);
    const outcome = await call('/api/v1/import/openapi/preview', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: document });
    lock.current.preview = false;
    setReading(false);
    if (!outcome.ok) {
      setPreviewError(describe('preview', outcome.failure));
      return;
    }
    const endpoints = asPreview(outcome.value);
    if (!endpoints) {
      setPreviewError({ message: text.fallback });
      return;
    }
    setPreview(endpoints);
  }

  async function runImport() {
    if (!preview || lock.current.import) return;
    const payload = { name: 'OpenAPI import', endpoints: preview };
    if (new TextEncoder().encode(JSON.stringify(payload)).length > IMPORT_LIMIT) {
      setImportError({ message: text.contractTooLarge });
      return;
    }
    lock.current.import = true;
    setCreating(true);
    setImportError(null);
    const outcome = await call('/api/v1/mocks/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    lock.current.import = false;
    setCreating(false);
    if (!outcome.ok) {
      setImportError(describe('import', outcome.failure));
      return;
    }
    const created = asCreated(outcome.value);
    if (!created) {
      setImportError({ message: text.fallback });
      return;
    }
    setPreview(null);
    onCreated(created);
  }

  function startImport() {
    if (hasActiveMock) setConfirming(true);
    else void runImport();
  }

  return <section className="section" id="openapi-import"><div className="section-heading compact"><div><span className="eyebrow">Contract import</span><h2>Preview an OpenAPI contract.</h2></div><p>Paste an OpenAPI 3.x YAML or JSON document. Review the generated routes and scenarios before creating a disposable mock.</p></div>
    <form onSubmit={previewContract} noValidate aria-busy={reading}>
      <label htmlFor="openapi-document">OpenAPI document</label>
      <p className="hint" id="openapi-hint">OpenAPI 3.x, up to 256 KiB and 5 routes.</p>
      <textarea id="openapi-document" value={document} onChange={event => change(event.target.value)} placeholder={placeholder} aria-describedby="openapi-hint" required />
      <button className="button secondary" type="submit" disabled={reading}>{reading ? 'Reading contract…' : <>Preview contract <span>→</span></>}</button>
      <ErrorMessage error={previewError} />
    </form>
    {preview && <section className="result" aria-labelledby="preview-heading" ref={previewRef}>
      <h3 id="preview-heading" className="preview-heading">{preview.length} {preview.length === 1 ? 'route' : 'routes'} ready to review</h3>
      <ul className="route-list">{preview.map((endpoint, index) => <li key={`${endpoint.method}-${endpoint.path}-${index}`}>
        <details><summary><span className="route-line"><span className="method">{endpoint.method}</span><span className="path">{endpoint.path}</span><span className="status">{endpoint.status_code}</span></span></summary>
          <pre tabIndex={0}><code>{pretty(endpoint.body)}</code></pre>
          {endpoint.scenarios?.filter(scenario => scenario.status_code !== endpoint.status_code).map(scenario => <div key={scenario.status_code}><p className="note">Status {scenario.status_code}</p><pre tabIndex={0}><code>{pretty(scenario.body)}</code></pre></div>)}
        </details>
      </li>)}</ul>
      {confirming
        ? <ConfirmPanel onKeep={() => { returnFocus.current = true; setConfirming(false); }} onConfirm={() => { setConfirming(false); void runImport(); }} />
        : <button className="button primary" type="button" ref={importButton} disabled={creating} onClick={startImport}>{creating ? 'Creating mock…' : 'Create mock from contract'}</button>}
      <ErrorMessage error={importError} />
    </section>}
  </section>;
}
