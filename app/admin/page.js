'use client';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Shield, LogOut, RefreshCw, Users } from 'lucide-react';
import Events from '@/components/Events';
import { StatBox } from '@/components/brut';
import { api, fmt, useAuth } from '@/lib/client';

function LoginGate() {
  return (
    <div className="min-h-screen grid place-items-center p-6">
      <section className="brut-lg p-7 max-w-md space-y-5">
        <h1 className="flex items-center gap-2 font-comic text-3xl"><Shield /> Admin access</h1>
        <p>Sign in with the authorized Google account to manage PayToTrend.</p>
        <a href="/api/auth/google" onClick={() => sessionStorage.setItem('dc_after_login', location.hash === '#events' ? '/admin#events' : '/admin')}
          className="brut-btn block text-center py-3">Continue with Google</a>
        <a href="/" className="block text-center underline">Back to leaderboard</a>
      </section>
    </div>
  );
}

function AdminPresence({ refreshKey }) {
  const [snapshot, setSnapshot] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true, pending = false;
    async function refresh() {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const data = await api('/admin/presence');
        if (current) {
          setSnapshot(data);
          setFailed(false);
        }
      } catch {
        if (current) setFailed(true);
      } finally { pending = false; }
    }
    refresh();
    const timer = setInterval(refresh, 10000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      current = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [refreshKey]);
  return (
    <section aria-label="Live visitors" className="mb-5 flex flex-wrap items-center gap-x-5 gap-y-2 border-[3px] border-black rounded-xl bg-white p-4 shadow-[4px_4px_0_black]">
      <div className="flex items-center gap-3">
        <span className="flex items-center gap-2 px-3 py-1 rounded-full border-2 border-black text-xs font-bold uppercase bg-[#b5fa75]">
          <Users size={16} strokeWidth={2.5}/> Live visitors
        </span>
        <strong className="text-3xl tabular-nums" aria-live="polite">
          {failed || !snapshot ? '—' : snapshot.online.toLocaleString('en-US')}
        </strong>
      </div>
      <p className="text-sm font-medium">Browsers active in the last 60 seconds, including guests. Admin pages don’t count.</p>
      <span className="text-xs font-semibold sm:ml-auto">
        {failed ? 'Count unavailable · Retrying' : snapshot ? 'Updated ' + new Date(snapshot.at).toLocaleTimeString() + ' · Every 10s' : 'Checking…'}
      </span>
    </section>
  );
}

const TABS = ['Overview', 'Events', 'Listings', 'Payments', 'Users', 'Connects'];

export default function AdminPage() {
  const { user, ready, logout } = useAuth();
  const [tab, setTab] = useState('Overview');
  const [presenceRefresh, setPresenceRefresh] = useState(0);
  const [eventRefresh, setEventRefresh] = useState(0);
  const [overview, setOverview] = useState(null);
  const [listings, setListings] = useState([]);
  const [contributions, setContributions] = useState([]);
  const [users, setUsers] = useState([]);
  const [connects, setConnects] = useState([]);
  const [gateway, setGateway] = useState('');
  const [busy, setBusy] = useState(false);

  const loadTab = useCallback(async (t) => {
    if (t === 'Events') return;
    setBusy(true);
    try {
      if (t === 'Overview') setOverview(await api('/admin/overview'));
      if (t === 'Listings') setListings((await api('/admin/listings')).listings || []);
      if (t === 'Payments') setContributions((await api('/admin/contributions')).contributions || []);
      if (t === 'Users') setUsers((await api('/admin/users')).users || []);
      if (t === 'Connects') setConnects((await api('/admin/connects')).connects || []);
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  }, []);

  useEffect(() => {
    const selectTab = () => setTab(TABS.find(t => '#' + t.toLowerCase() === location.hash) || 'Overview');
    selectTab();
    window.addEventListener('hashchange', selectTab);
    return () => window.removeEventListener('hashchange', selectTab);
  }, []);

  useEffect(() => { if (user?.role === 'admin') loadTab(tab); }, [user, tab, loadTab]);

  if (!ready) return <div className="p-10 font-comic text-3xl">Loading...</div>;
  if (!user || user.role !== 'admin') return <LoginGate />;

  const updateListing = async (id, patch) => {
    try {
      await api(`/admin/listings/${id}`, { method: 'PATCH', body: patch });
      toast.success('Updated');
      loadTab('Listings');
      setOverview(null);
    } catch (e) { toast.error(e.message); }
  };

  return (
    <div className="min-h-screen">
      <header className="border-b-4 border-black bg-black text-[#FFE156]">
        <div className="max-w-7xl mx-auto px-4 py-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Shield size={24} strokeWidth={3} />
            <div>
              <div className="font-comic text-2xl leading-none">Admin dashboard</div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-white">{user.email}</div>
            </div>
          </div>
          <div className="flex gap-2">
            <button aria-label="Refresh tab" onClick={() => {
              setPresenceRefresh(i => i + 1);
              if (tab === 'Events') setEventRefresh(i => i + 1);
              else loadTab(tab);
            }} className="brut-btn px-3 py-2 bg-white text-black text-sm inline-flex items-center gap-1"><RefreshCw size={14} strokeWidth={3} /></button>
            <a href="/" className="brut-btn px-3 py-2 bg-[#FFE156] text-black text-sm">Site</a>
            <button onClick={logout} className="brut-btn px-3 py-2 bg-[#FF5DA2] text-white text-sm inline-flex items-center gap-1"><LogOut size={14} strokeWidth={3} /></button>
          </div>
        </div>
      </header>

      <div className="max-w-7xl mx-auto px-4 py-6">
        <AdminPresence refreshKey={presenceRefresh}/>
        <div className="flex gap-2 overflow-x-auto pb-2">
          {TABS.map(t => (
            <button key={t} aria-pressed={t === tab} onClick={() => {
              history.replaceState(null, '', '/admin#' + t.toLowerCase());
              setTab(t);
            }} className={`brut-btn px-4 py-2 whitespace-nowrap text-sm ${tab === t ? 'is-active bg-black text-[#FFE156]' : 'is-light bg-white'}`}>{t}</button>
          ))}
        </div>

        {busy && <div className="mt-4 font-bold text-sm">Loading...</div>}

        {tab === 'Events' && <Events admin refreshKey={eventRefresh}/>}

        {tab === 'Overview' && overview && (
          <div className="mt-5 space-y-5">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <StatBox color="#FFE156" label="Total trending" value={fmt(overview.totalRaised)} sub={`${overview.totalBackers || 0} payments`} />
              <StatBox color="#A0F04D" label="Active profiles" value={overview.liveBattles} sub="on the ranking board" />
              <StatBox color="#4DD4E6" label="Registered users" value={overview.users} sub={`${overview.connects} connect requests`} />
              <StatBox color="#B285FF" label="Platform volume" value={fmt(overview.totalRaised)} sub="paid visibility" />
              <StatBox color="#FF5DA2" label="Listings" value={overview.totalListings} sub={`${overview.rejected} rejected`} />
            </div>
            <div className="flex gap-4 items-center flex-wrap">
              <button className="brut-btn p-3" onClick={async () => {
                setGateway('Checking…');
                try {
                  const result = await api('/admin/gateway');
                  setGateway(result.live ? 'Razorpay connected · Live' : 'Razorpay connected · Test');
                } catch { setGateway('Could not verify Razorpay credentials.'); }
              }}>Check Razorpay</button>
              <span role="status">{gateway}</span>
            </div>
            {!!overview.refunds?.length && <section className="brut p-4 bg-white">
              <h2 className="font-comic text-2xl">Withdrawal refunds</h2>
              {overview.refunds.map(r=><p key={r.id} className="py-2 break-words">
                {r.listingName} · {fmt(r.amount)} · {r.status === 'REFUND_REVIEW' ? 'Manual review required' : 'Pending'}
                {r.refundErrors ? ' · Check Razorpay' : ''} · {r.providerRef || r.id}
              </p>)}
            </section>}
            <div className="grid md:grid-cols-2 gap-4">
              <div className="brut p-4 bg-white">
                <div className="font-comic text-2xl mb-2">Top trending profiles</div>
                {(overview.top || []).map((l, i) => (
                  <div key={l.id} className="flex items-center justify-between border-b-2 border-dashed border-black py-2 text-sm font-bold">
                    <span>#{i + 1} {l.logo} {l.name}</span>
                    <span>{fmt(l.raised)}</span>
                  </div>
                ))}
              </div>
              <div className="brut p-4 bg-white">
                <div className="font-comic text-2xl mb-2">Latest payments</div>
                {(overview.recent || []).map(c => (
                  <div key={c.id} className="flex items-center justify-between border-b-2 border-dashed border-black py-2 text-sm font-bold">
                    <span>{c.backerName} → {c.listingName}</span>
                    <span>{fmt(c.amount)}</span>
                  </div>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
              <StatBox label="Registered users" value={overview.users} />
              <StatBox label="Connect requests" value={overview.connects} />
              <StatBox label="Paid ranking volume" value={fmt(overview.selfPaidTotal || overview.totalRaised)} sub="owners paying for position" />
            </div>
          </div>
        )}

        {tab === 'Listings' && (
          <div className="mt-5 grid gap-3">
            {listings.map(l => (
              <div key={l.id} className="brut p-4 bg-white flex flex-wrap items-center gap-3 justify-between">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-11 h-11 brut bg-[#FFE156] flex items-center justify-center text-xl">{l.logo}</div>
                  <div className="min-w-0">
                    <div className="font-comic text-xl leading-none truncate">{l.name}</div>
                    <div className="text-xs font-bold uppercase opacity-70">{l.category} • {l.status} • {fmt(l.raised)} • {l.backers} payments</div>
                  </div>
                </div>
                {l.status !== 'WITHDRAWN' && <div className="flex flex-wrap gap-2">
                  <button onClick={() => updateListing(l.id, { status: 'APPROVED' })} className="brut-btn px-3 py-2 bg-[#A0F04D] text-xs">Approve</button>
                  <button onClick={() => updateListing(l.id, { status: 'REJECTED' })} className="brut-btn px-3 py-2 bg-[#FF5C4D] text-white text-xs">Reject</button>
                  <button onClick={() => updateListing(l.id, { verified: !l.verified })} className="brut-btn px-3 py-2 bg-white text-xs">{l.verified ? 'Unverify' : 'Verify'}</button>
                </div>}
              </div>
            ))}
          </div>
        )}

        {tab === 'Payments' && (
          <div className="mt-5 brut p-4 bg-white">
            {contributions.map(c => (
              <div key={c.id} className="flex flex-wrap justify-between border-b-2 border-dashed border-black py-2 text-sm font-bold gap-2">
                <span>🔥 {c.backerName} → {c.listingName}</span>
                <span>{fmt(c.amount)} • {new Date(c.createdAt).toLocaleString()}</span>
              </div>
            ))}
          </div>
        )}

        {tab === 'Users' && (
          <div className="mt-5 brut p-4 bg-white">
            {users.map(u => (
              <div key={u.id} className="flex flex-wrap justify-between border-b-2 border-dashed border-black py-2 text-sm font-bold gap-2">
                <span>{u.name} • {u.email}</span>
                <span>{u.role} • {u.provider || 'email'} • {new Date(u.createdAt).toLocaleDateString()}</span>
              </div>
            ))}
          </div>
        )}

        {tab === 'Connects' && (
          <div className="mt-5 brut p-4 bg-white">
            {connects.length === 0 && <div className="font-bold text-sm">No connect requests yet.</div>}
            {connects.map(c => (
              <div key={c.id} className="border-b-2 border-dashed border-black py-2 text-sm font-bold">
                <div>{c.userName} ({c.userEmail}) → {c.listingName}</div>
                {c.message && <div className="font-medium opacity-80">“{c.message}”</div>}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
