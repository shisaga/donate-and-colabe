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
  const [showDetails, setShowDetails] = useState(false);
  const explanation = count == null ? 'Live leaderboard' :
    count.toLocaleString('en-US') + ' active browser' + (count === 1 ? '' : 's') + ' in the past minute × 1,200 points';
  return (
    <div className="trend-points">
      <button type="button" className="live" title={explanation} disabled={count == null}
        aria-expanded={showDetails && count != null} onClick={()=>setShowDetails(v=>!v)}
        onBlur={()=>setShowDetails(false)} onKeyDown={e=>{if(e.key==='Escape') setShowDetails(false)}}>
        <i aria-hidden="true"/>Trend points
        {count != null && <span>{compactCount.format(count * 1200)}</span>}
      </button>
      {showDetails && count != null && <small>{explanation}</small>}
    </div>
  );
}
