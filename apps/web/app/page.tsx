'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { CreateForm } from './components/CreateForm';
import { ImportSection } from './components/ImportSection';
import { ResultCard } from './components/ResultCard';
import { apiOrigin, asRoutes, call, describe, text, type ActiveMock, type Created, type Route } from './lib/api';
import { STORAGE_KEY, forgetMock, isValidMock, loadMock, saveMock } from './lib/storage';

export default function Home() {
  const [mock, setMock] = useState<ActiveMock | null>(null);
  const [routes, setRoutes] = useState<Route[] | null>(null);
  const [routesError, setRoutesError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [replacing, setReplacing] = useState(false);
  const [focusSignal, setFocusSignal] = useState(0);
  const [storageBlocked, setStorageBlocked] = useState(false);
  const stepHeading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    void fetch(`${apiOrigin}/api/v1/telemetry/page-view`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ source: 'landing' }), keepalive: true }).catch(() => undefined);
  }, []);

  const forget = useCallback((message = '') => {
    forgetMock();
    setMock(null);
    setRoutes(null);
    setRoutesError(null);
    setReplacing(false);
    setNotice(message);
  }, []);

  // Reads the route list from the API. The server is the source of truth; nothing about routes is stored in the browser.
  const loadRoutes = useCallback(async (current: ActiveMock, quiet = false) => {
    if (!quiet) { setRoutes(null); setRoutesError(null); }
    const outcome = await call(`/api/v1/mocks/${current.key}`, { token: current.token });
    if (!outcome.ok) {
      const described = describe('load', outcome.failure);
      if (described.unauthorized) forget(text.unauthorized);
      else if (!quiet) setRoutesError(described.message);
      return;
    }
    const list = asRoutes((outcome.value as { endpoints?: unknown } | null)?.endpoints ?? []);
    if (!list) { if (!quiet) setRoutesError(text.fallback); return; }
    setRoutes(list);
    setRoutesError(null);
  }, [forget]);

  // Restore the saved mock after a reload (in an effect, so server and client render the same first page).
  useEffect(() => {
    const saved = loadMock();
    if (!saved.mock) return;
    setMock(saved.mock);
    void loadRoutes(saved.mock);
  }, [loadRoutes]);

  // Another tab forgot or replaced the mock.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== STORAGE_KEY) return;
      const saved = loadMock();
      setMock(saved.mock);
      setRoutes(null);
      setReplacing(false);
      if (saved.mock) void loadRoutes(saved.mock);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [loadRoutes]);

  // The mock expires on its own: leave the card when its time is up.
  useEffect(() => {
    if (!mock) return;
    const check = () => { if (Date.parse(mock.expiresAt) <= Date.now()) forget(text.unauthorized); };
    const timer = window.setTimeout(check, Math.min(Math.max(Date.parse(mock.expiresAt) - Date.now(), 0), 2 ** 31 - 1));
    document.addEventListener('visibilitychange', check);
    return () => { window.clearTimeout(timer); document.removeEventListener('visibilitychange', check); };
  }, [mock, forget]);

  function created(value: Created) {
    const next = { key: value.key, token: value.token, expiresAt: value.expiresAt };
    // The previous token is dropped only now that the new mock exists.
    forgetMock();
    setStorageBlocked(isValidMock(next, Date.now()) ? !saveMock(next) : false);
    setMock(next);
    setRoutes(value.routes);
    setRoutesError(null);
    setReplacing(false);
    setNotice('');
    setFocusSignal(signal => signal + 1);
  }

  const showCard = mock !== null && !replacing;

  const structuredData = { '@context': 'https://schema.org', '@type': 'WebApplication', name: 'Mocklet', url: 'https://mocklet.mikrolyt.com', applicationCategory: 'DeveloperApplication', operatingSystem: 'Any', description: 'Create disposable mock API endpoints before the backend is ready.' };

  return <main><script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(structuredData) }} />
    <header className="site-header"><div className="topbar-left"><a className="brand" href="https://mikrolyt.com"><span className="brand-mark">M</span><span className="wordmark">Mocklet <small>by Mikrolyt</small><span className="dot">.</span></span></a></div><nav aria-label="Main navigation"><a href="#how-it-works">How it works</a><a href="#case-study">Case study</a><a href="#playground">Try it</a><a href="https://docs.mikrolyt.com/mocklet">Docs</a></nav></header><div className="route-stripe" />

    <section className="hero" id="top"><div className="eyebrow"><span className="status-dot" /> API contract, made executable</div><h1>Build the frontend <em>before</em> the backend is ready.</h1><p className="hero-copy">Create a disposable mock API, point your app at a stable response, and keep shipping while the real service is still being built.</p><div className="hero-actions"><a className="button primary" href="#playground">Create a mock API <span>→</span></a><a className="text-link" href="#case-study">See a realistic workflow <span>↓</span></a></div><div className="hero-proof"><span>✓ No account required</span><span>✓ Expires automatically</span><span>✓ Shareable HTTP endpoints</span></div></section>

    <section className="demo-strip" aria-label="Example mock API response"><div className="demo-caption"><span className="mini-label">A response your frontend can use today</span><strong>GET /checkout/session</strong><small>Mocklet endpoint · 200 OK</small></div><pre><code>{`{
  "session_id": "sess_demo_123",
  "status": "ready",
  "total": 4999,
  "currency": "IDR"
}`}</code></pre><div className="demo-note"><span>↗</span><p>Replace it with your real API later. Your UI contract stays the same.</p></div></section>

    <section className="section" id="how-it-works"><div className="section-heading"><div><span className="eyebrow">A smaller feedback loop</span><h2>From idea to working integration in minutes.</h2></div><p>Mocklet gives product teams a simple seam between “we know what the API should do” and “the API is deployed.”</p></div><div className="steps"><article><span className="step-number">01</span><h3>Define the contract</h3><p>Choose a method, path, status code, and JSON response that match the interface your client needs.</p></article><article><span className="step-number">02</span><h3>Point your app at it</h3><p>Use the public URL in your local environment, story, prototype, or integration test.</p></article><article><span className="step-number">03</span><h3>Replace it when ready</h3><p>When the backend ships, swap the base URL. The frontend work is already exercised against a real HTTP response.</p></article></div></section>

    <section className="case-study" id="case-study"><div className="case-copy"><span className="eyebrow">Realistic workflow case study</span><h2>Checkout UI today.<br /><span>Payment service later.</span></h2><p>A frontend engineer is building a checkout flow. The payment contract is agreed, but the service is still in development. Instead of hardcoding loading states or waiting on a shared environment, the team creates a disposable Mocklet endpoint.</p><a className="text-link" href="#playground">Create this example <span>→</span></a></div><div className="case-timeline"><div className="timeline-item"><span className="timeline-dot">1</span><div><strong>Frontend owns the contract</strong><p>Checkout calls <code>GET /checkout/session</code> and renders the agreed response.</p></div></div><div className="timeline-line" /><div className="timeline-item"><span className="timeline-dot">2</span><div><strong>Mocklet unblocks the build</strong><p>The UI can be reviewed with realistic data before payment infrastructure is deployed.</p></div></div><div className="timeline-line" /><div className="timeline-item"><span className="timeline-dot muted">3</span><div><strong>Production API takes over</strong><p>Change the environment URL when the real endpoint is ready. The mock expires on its own.</p></div></div></div></section>

    <section className="playground section" id="playground"><div className="section-heading compact"><div><span className="eyebrow">Interactive playground</span><h2>Create your first disposable endpoint.</h2></div><p>Start with the checkout example, then add more routes to the same mock API.</p></div>{notice && <p className="notice" role="status">{notice}</p>}{showCard && mock ? <ResultCard mock={mock} routes={routes} routesError={routesError} storageBlocked={storageBlocked} focusSignal={focusSignal} onRetryRoutes={() => void loadRoutes(mock)} onRoutesChanged={setRoutes} onRefresh={() => loadRoutes(mock, true)} onUnauthorized={() => forget(text.unauthorized)} onCreateAnother={() => { setReplacing(true); window.setTimeout(() => stepHeading.current?.focus(), 0); }} /> : <CreateForm onCreated={created} headingRef={stepHeading} />}</section>

    <ImportSection hasActiveMock={mock !== null} onCreated={created} />

    <section className="faq section"><div className="section-heading compact"><div><span className="eyebrow">Before you start</span><h2>Simple by design.</h2></div></div><div className="faq-grid"><details open><summary>What is a mock API?</summary><p>A mock API is a temporary HTTP endpoint that returns a predictable response. It lets your frontend, QA flow, or integration prototype work before the real backend is available.</p></details><details><summary>How long does a mock last?</summary><p>Anonymous mocks are disposable and expire automatically. This keeps the playground useful for development without turning it into a permanent data store.</p></details><details><summary>Can I use it for production traffic?</summary><p>Mocklet is designed for development, prototyping, and controlled integration work—not as a replacement for your production backend.</p></details><details><summary>Do I need an account?</summary><p>No account is required for the current anonymous-first workflow. Keep the management token private when you create a mock.</p></details></div></section>

    <footer><div className="brand"><span className="brand-mark">M</span><span className="wordmark">Mocklet</span></div><p>Build against the contract. Ship with confidence.</p><a href="https://github.com/frachman/mocklet" rel="noreferrer">Open source</a><span className="by-mikrolyt">Part of the <a href="https://mikrolyt.com">Mikrolyt</a> developer tools.</span></footer>
  </main>;
}
