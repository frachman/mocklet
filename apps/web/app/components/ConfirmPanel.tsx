'use client';

import { useEffect, useRef } from 'react';

/** Inline confirmation before the browser forgets the current token. Focus starts on the safe choice. */
export function ConfirmPanel({ onKeep, onConfirm }: { onKeep: () => void; onConfirm: () => void }) {
  const keepRef = useRef<HTMLButtonElement>(null);
  useEffect(() => keepRef.current?.focus(), []);
  return <div className="confirm" role="group" aria-labelledby="confirm-text" onKeyDown={event => { if (event.key === 'Escape') onKeep(); }}>
    <p id="confirm-text">Create another mock? This browser will forget the current token, and you will no longer be able to change that mock.</p>
    <div className="confirm-actions">
      <button type="button" className="button primary" ref={keepRef} onClick={onKeep}>Keep current mock</button>
      <button type="button" className="button secondary" onClick={onConfirm}>Forget and continue</button>
    </div>
  </div>;
}
