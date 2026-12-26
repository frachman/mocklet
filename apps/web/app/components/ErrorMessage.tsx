'use client';

import { useEffect, useRef } from 'react';
import type { Described } from '../lib/api';

/** An error placed next to the button that was pressed. The original API text, when kept, is plain text under "Technical details". */
export function ErrorMessage({ error, id }: { error: Described | null; id?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  // The message sits just below the pressed button. On a short screen that can be below the fold, so bring it into view.
  useEffect(() => {
    if (error) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);
  if (!error) return null;
  return <div className="error" role="alert" id={id} ref={ref}>
    <p>{error.message}</p>
    {error.technical && <details className="technical"><summary>Technical details</summary><pre tabIndex={0}><code>{error.technical}</code></pre></details>}
  </div>;
}

export function FieldError({ id, message }: { id: string; message?: string }) {
  return message ? <p className="field-error" id={id}>{message}</p> : null;
}
