'use client';
import { useState } from 'react';

export default function Unsubscribe() {
  const [state, setState] = useState('ready');
  async function stop() {
    setState('saving');
    try {
      const response = await fetch('/api/unsubscribe', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: location.hash.slice(1) }),
      });
      if (!response.ok) throw new Error();
      setState('done');
    } catch { setState('error'); }
  }
  return (
    <main className="min-h-screen grid place-items-center bg-[#4DD4E6] px-5 text-black">
      <section className="brut bg-white max-w-md p-7 space-y-5">
        <strong>PayToTrend</strong>
        <h1 className="font-comic text-3xl" aria-live="polite">
          {state === 'done' ? 'Rank and event emails are off' : 'Stop rank and event emails?'}
        </h1>
        {state === 'error' && <p role="alert">This link didn’t work. Try the latest email or manage updates in your dashboard.</p>}
        {state !== 'done' && <button className="brut-btn bg-[#FFE156] px-4 py-2" disabled={state === 'saving'} onClick={stop}>Unsubscribe</button>}
        <a href="/dashboard" className="block underline">Go to dashboard</a>
      </section>
    </main>
  );
}
