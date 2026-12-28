'use client';

import { usePathname } from 'next/navigation';
import { createContext, useContext, useEffect, useState } from 'react';

const Online = createContext(null);

export function Presence({ children }) {
  const isAdminPage = usePathname() === '/admin';
  const [count, setCount] = useState(null);
  useEffect(() => {
    // Reading the dashboard must never add a visitor to its own count.
    if (isAdminPage) return;
    let timer, active = true, pending = false;
    const controller = new AbortController();
    async function refresh() {
      clearTimeout(timer);
      if (!active || document.hidden || pending) return;
      pending = true;
      try {
        const response = await fetch('/api/presence', {
          method: 'POST', headers: { 'X-PTT-Presence': '1' }, signal: controller.signal,
        });
        const data = response.ok && await response.json();
        if (active) setCount(Number.isSafeInteger(data.online) ? data.online : null);
      } catch {
        if (active) setCount(null);
      } finally {
        pending = false;
        if (active && !document.hidden) timer = setTimeout(refresh, 25000);
      }
    }
    function visible() {
      if (document.hidden) setCount(null);
      refresh();
    }
    document.addEventListener('visibilitychange', visible);
    refresh();
    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
      document.removeEventListener('visibilitychange', visible);
    };
  }, [isAdminPage]);
  return <Online.Provider value={count}>{children}</Online.Provider>;
}

const compactCount = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

export function LiveCount() {
  const count = useContext(Online);
  return (
    <span className="live" title={count == null ? 'Live leaderboard' : count.toLocaleString('en-US') + ' active browsers in the past minute, including guests'}>
      Live{count != null && <><i aria-hidden="true"/><span>{compactCount.format(count)}</span></>}
    </span>
  );
}
