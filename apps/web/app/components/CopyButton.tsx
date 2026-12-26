'use client';

import { useEffect, useRef, useState } from 'react';

type State = 'idle' | 'copied' | 'failed';

/** Copies text and tells assistive technology: the status region exists before it is filled, so "Copied" is announced. */
export function CopyButton({ value, label, accessibleName }: { value: string; label: string; accessibleName?: string }) {
  const [state, setState] = useState<State>('idle');
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy() {
    let next: State = 'copied';
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      next = 'failed';
    }
    setState(next);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState('idle'), 3000);
  }

  return <span className="copy">
    <button type="button" className="button secondary copy-button" onClick={copy} aria-label={accessibleName}>{state === 'copied' ? 'Copied' : label}</button>
    <span className="visually-hidden" role="status">{state === 'copied' ? 'Copied' : ''}</span>
    {state === 'failed' && <span className="copy-failed" role="alert">Copy failed. Select the text and copy it manually.</span>}
  </span>;
}
