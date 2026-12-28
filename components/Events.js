'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, Crown, Flag, Timer, Trophy } from 'lucide-react';
import { toast } from 'sonner';
import { api, fmt } from '@/lib/client';
import { Avatar } from './Leaderboard';

const ist = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric',
  hour: 'numeric', minute: '2-digit',
});
const date = time => ist.format(time) + ' IST';
const states = { live: 'Live', scheduled: 'Upcoming', ended: 'Final', off: 'Off' };
const pad = n => String(n).padStart(2, '0');

function Clock({ time }) {
  const s = Math.max(0, Math.ceil(time / 1000));
  if (!s) return <span>Updating…</span>;
  return <span className="event-digits" role="timer">
    {Math.floor(s / 86400)}d {pad(Math.floor(s / 3600) % 24)}:{pad(Math.floor(s / 60) % 60)}:{pad(s % 60)}
  </span>;
}

function AdminActions({ event, refresh }) {
  const [input, setInput] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const { kind, revision, state, from, renew } = event;
  const send = async (action, start = null) => {
    if (busy) return;
    if (start !== null && !Number.isFinite(start)) return toast.error('Choose a valid start date.');
    setBusy(true);
    try {
      await api('/admin/events', { method: 'POST', body: { kind, revision, state, from: from ?? null, action, start } });
      toast.success(event.title + ' updated');
      setInput('');
    } catch (e) { toast.error(e.message); }
    finally {
      await refresh();
      setBusy(false);
      setConfirm(false);
    }
  };

  return <fieldset className="event-controls" disabled={busy}>
    {state === 'live' ? <>
      <p>{renew ? 'Next round starts automatically.' : 'This series will stop after this round.'}</p>
      <button onClick={() => send(renew ? 'stopRenewal' : 'renew')}>
        {renew ? 'Stop after this round' : 'Enable auto-renewal'}
      </button>
      {!confirm ? <button onClick={() => setConfirm(true)}>End now</button> :
        <div className="event-confirm">
          <p>Close {event.title} now? This finalizes the standings and stops future rounds.</p>
          <button onClick={() => send('end')}>Confirm end</button>
          <button onClick={() => setConfirm(false)}>Keep running</button>
        </div>}
    </> : <>
      <label>Start date and time (IST)
        <input type="datetime-local" value={input} onChange={e => setInput(e.target.value)} />
      </label>
      <p>Repeats every {kind === 'weekly' ? 'seven days' : 'calendar month'} until stopped.</p>
      <button disabled={!input} onClick={() => send('schedule', Date.parse(input + '+05:30'))}>
        {state === 'scheduled' ? 'Reschedule' : 'Schedule'}
      </button>
      <button onClick={() => send('schedule')}>Start now</button>
      {state === 'scheduled' && <button onClick={() => send('cancel')}>Cancel schedule</button>}
    </>}
  </fieldset>;
}

function Standings({ event }) {
  const { state, leaders, previous, winner, from, end } = event;
  return <div className="event-results">
    {from != null && <p className="event-dates">{date(from)} – {date(end)}</p>}
    {leaders.length > 0 ? <>
      <h3>{state === 'ended' ? 'Final' : 'Current'} top 10 · All categories</h3>
      <ol>{leaders.map((profile, i) => <li key={profile.id}>
        <strong>#{i + 1}</strong>
        <Avatar listing={profile}/>
        <a href={'/?profile=' + encodeURIComponent(profile.id) + '#leaderboard'}>{profile.name}</a>
        <b>{fmt(profile.score)}</b>
      </li>)}</ol>
    </> : state === 'live' ? <p>No boosts yet. The first confirmed boost takes the lead.</p>
      : state === 'ended' ? <p>No qualifying boosts this round.</p>
      : <p>{state === 'scheduled' ? 'Scoring starts when the countdown ends.' : 'No round scheduled.'}</p>}
    {previous && <p className="event-previous"><Crown size={18} fill="#ffdf38"/>
      {winner ? 'Previous winner · ' + winner.name + ' · ' + fmt(winner.score) : 'No winner last round'}
    </p>}
    <p className="event-rules">Rankings use the total value of boosts credited during the round. One boost counts in both active events. Wallet top-ups do not count. The first profile to reach a tied score ranks higher. Lifetime rankings stay in place.</p>
    {state === 'live' && <a className="event-jump" href="#leaderboard">Find a profile to boost ↓</a>}
  </div>;
}

export default function Events({ admin = false, refreshKey = 0 }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(false);
  const [open, setOpen] = useState(null);
  const [now, setNow] = useState(0);
  const request = useRef(0);
  const refresh = useCallback(async () => {
    const seq = ++request.current;
    try {
      const result = await api('/events');
      if (seq !== request.current) return;
      setNow(result.now);
      setData({ ...result, received: performance.now() });
      setError(false);
    } catch { if (seq === request.current) setError(true); }
  }, []);
  useEffect(() => {
    refresh();
    const check = () => { if (!document.hidden) refresh(); };
    const interval = setInterval(check, 30000);
    document.addEventListener('visibilitychange', check);
    return () => {
      request.current++;
      clearInterval(interval);
      document.removeEventListener('visibilitychange', check);
    };
  }, [refresh, refreshKey]);

  useEffect(() => {
    if (!data) return;
    const timer = setInterval(() => setNow(data.now + performance.now() - data.received), 1000);
    const deadlines = data.events.map(e => e.state === 'scheduled' ? e.from : e.state === 'live' ? e.end : Infinity);
    const delay = Math.min(...deadlines) - data.now;
    const timeout = delay < 2147483000 ? setTimeout(refresh, Math.max(0, delay) + 80) : null;
    return () => { clearInterval(timer); clearTimeout(timeout); };
  }, [data, refresh]);

  const events = (data?.events || []).filter(e => admin || e.state !== 'off');
  const selected = events.find(e => e.kind === open);
  if (data && !admin && !events.length && !error) return <div id="events" className="wrap event-empty">No events scheduled.</div>;
  return <section id="events" aria-label="Ranking events" className={'ptt-events ' + (admin ? 'manage-events' : 'wrap')}>
    {admin && <><h2 className="font-comic text-3xl">Manage events</h2>
      <p>All dates use India time. Events count verified boosts across all categories. Ending an event leaves lifetime scores intact.</p></>}
    {error ? <p role="alert">Event data unavailable. <button onClick={refresh}>Try again</button></p> :
      !data ? <p role="status">Loading events…</p> : <>
      <div className="event-pair">
        {events.map(e => {
          const Icon = e.kind === 'weekly' ? Trophy : Crown;
          const upcoming = e.state === 'scheduled';
          const running = e.state === 'live' || upcoming;
          const leader = e.leaders[0];
          const Tag = admin ? 'div' : 'button';
          return <div key={e.kind} className={'event-shell ' + e.kind}>
            <Tag className="event-face" {...(!admin ? {
              'aria-expanded': e.kind === open, 'aria-controls': 'event-panel',
              onClick: () => setOpen(e.kind === open ? null : e.kind),
            } : {})}>
              <span className="event-emblem"><Icon size={28} strokeWidth={2.5} fill="#ffdf38"/></span>
              <span className="event-copy">
                <span className="event-title">{e.title}</span>
                <span className="event-caption">{leader ? (running ? '#1 ' : 'Winner · ') + leader.name :
                  e.state === 'live' ? 'Live · View standings' : states[e.state]}</span>
              </span>
              {running && <span className="event-clock"><span><Timer size={13}/>{upcoming ? 'Starts in' : 'Ends in'}</span>
                <Clock time={(upcoming ? e.from : e.end) - now}/>
              </span>}
              {!admin && <ChevronDown className="event-chevron" aria-hidden="true" size={20}/>}
            </Tag>
            {admin && <div className="event-admin">
              <p><Flag size={15}/> {states[e.state]}</p>
              {e.from != null && <p>{date(e.from)} – {date(e.end)}</p>}
              <AdminActions key={e.state + ':' + e.revision + ':' + e.from} event={e} refresh={refresh}/>
            </div>}
          </div>;
        })}
      </div>
      {!admin && <div id="event-panel" hidden={!selected}>{selected && <Standings event={selected}/>}</div>}
    </>}
  </section>;
}
