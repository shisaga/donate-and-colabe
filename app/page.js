'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ChevronRight, Copy, Share2, Zap } from 'lucide-react';
import { Modal } from '@/components/brut';
import { Header, Hero, HowItWorks, Ticker } from '@/components/Spotlight';
import Leaderboard, { Avatar } from '@/components/Leaderboard';
import Events from '@/components/Events';
import AuthModal from '@/components/AuthModal';
import InvestModal from '@/components/InvestModal';
import ListingFields from '@/components/ListingFields';
import ProfilePicker from '@/components/ProfilePicker';
import { api, compact, useAuth } from '@/lib/client';
import { useMoney } from '@/lib/currency';

const PLATFORMS = [
  { id: 'instagram', label: '📸 Instagram', enabled: true },
  { id: 'startup', label: '🚀 Startup', enabled: true },
  { id: 'product', label: '🛍 Product', enabled: true },
  { id: 'x', label: '𝕏 X', enabled: false },
  { id: 'youtube', label: '▶️ YouTube', enabled: false },
  { id: 'linkedin', label: '💼 LinkedIn', enabled: false },
];

function SubmitModal({ open, onClose, categories, onCreated, user, onNeedLogin, challenge }) {
  const { money } = useMoney();
  const [step, setStep] = useState(1);
  const [form, setForm] = useState({ type: 'PROFILE', name: '', tagline: '', logo: '🔥', website: '', category: 'instagram', contactEmail: '', image: '', network: 'instagram', handle: '', displayName: '' });
  const [targetRank, setTargetRank] = useState(1);
  const [loading, setLoading] = useState(false);
  const [quote, setQuote] = useState(null);
  const [preparing, setPreparing] = useState(false);

  useEffect(() => {
    if (!open || step !== 4) return;
    let active = true;
    setQuote(null);
    api('/challenge/quote?category=' + form.category + '&targetRank=' + targetRank)
      .then(q => { if (active) setQuote(q); })
      .catch(() => { if (active) toast.error('Could not load the latest ranks.'); });
    return () => { active = false; };
  }, [open, step, form.category, targetRank]);

  useEffect(() => {
    if (open) {
      setStep(1);
      setTargetRank(challenge?.rank || 1);
      setForm({
        type: 'PROFILE', name: '', tagline: '', logo: '🔥', website: '',
        category: challenge?.category || 'instagram', contactEmail: user?.email || '',
        image: '', network: 'instagram', handle: '', displayName: '',
      });
    }
  }, [open, user, challenge]);

  const createListing = async () => {
    if (!user) return onNeedLogin();
    setLoading(true);
    try {
      const d = await api('/listings', { method: 'POST', body: { ...form, listFree: true } });
      toast.success(d.existing ? 'You already have a profile in this category.' : 'Your profile is live!');
      onCreated(d.listing, targetRank);
    } catch (e) {
      toast.error(e.message);
    } finally { setLoading(false); }
  };

  return (
    <Modal open={open} onClose={onClose} wide title="Add your profile">
      {user && (
        <div className="mb-4 flex items-center gap-1 text-[11px] font-bold uppercase overflow-x-auto">
          {['Platform', 'Profile', 'Category', 'Rank'].map((l, i) => (
            <span key={l} className="inline-flex items-center gap-1 flex-shrink-0">
              {i > 0 && <ChevronRight size={12} />}
              <span className={step >= i + 1 ? '' : 'opacity-40'}>{i + 1}. {l}</span>
            </span>
          ))}
        </div>
      )}

      {!user ? (
        <div className="brut p-5 bg-[#FFE156] text-center space-y-3">
          <div className="font-comic text-3xl">Log in to compete</div>
          <p className="text-sm font-bold">You need an account before you can list a profile and fight for #1.</p>
          <button onClick={onNeedLogin} className="brut-btn px-6 py-3 bg-black text-[#FFE156] text-lg">Log in / Register</button>
        </div>
      ) : step === 1 ? (
        <div className="space-y-4">
          <h2 className="font-comic text-3xl">Choose your platform</h2>
          <div className="grid grid-cols-2 gap-3">
            {PLATFORMS.map(p => (
              <button key={p.id} disabled={!p.enabled}
                onClick={() => {
                  let defaultCat = 'instagram';
                  if (p.id === 'startup') defaultCat = 'startups';
                  if (p.id === 'product') defaultCat = 'products';
                  setForm(f => ({ ...f, network: p.id, category: challenge?.category || defaultCat }));
                  setStep(2);
                }}
                className={`brut-btn py-4 text-lg ${p.enabled ? 'bg-[#FFE156]' : 'bg-white opacity-50 cursor-not-allowed'}`}>
                {p.label}{!p.enabled && <div className="text-[10px] font-bold">COMING SOON</div>}
              </button>
            ))}
          </div>
        </div>
      ) : step === 2 ? (
        <div className="space-y-4">
          <h2 className="font-comic text-3xl">{form.network === 'product' ? 'Add your product' : 'Enter your profile'}</h2>
          <input
            value={form.website}
            onChange={e => {
              const v = e.target.value;
              const h = v.replace(/^https?:\/\/(www\.)?instagram\.com\//i, '').replace(/^@/, '').replace(/\/.*$/, '');
              setForm(f => ({
                ...f, website: v,
                ...(f.network === 'instagram' && { handle: h, name: !f.name || f.name === '@' + f.handle ? (h ? '@' + h : '') : f.name }),
              }));
            }}
            placeholder={form.network === 'instagram' ? "https://instagram.com/username" : "Website URL"}
            className="brut w-full p-3 outline-none"
          />
          <ProfilePicker form={form} setForm={setForm} />
          <input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} placeholder={form.network === 'startup' ? "Startup Name" : form.network === 'product' ? "Product Name" : "@username"} className="brut w-full p-3 outline-none" />
          <input value={form.displayName} onChange={e => setForm(f => ({ ...f, displayName: e.target.value }))} placeholder="Display name" className="brut w-full p-3 outline-none" />
          <input value={form.tagline} onChange={e => setForm(f => ({ ...f, tagline: e.target.value }))} placeholder="One-line bio (max 80 chars)" maxLength={80} className="brut w-full p-3 outline-none" />
          <details className="listing-extra" open={form.network === 'product' || undefined}>
            <summary>About, how it works &amp; photos</summary>
            <ListingFields product={form.network === 'product'} value={form.showcase}
              onChange={showcase=>setForm(f=>({...f,showcase}))} busy={preparing} setBusy={setPreparing}/>
          </details>
          <div className="flex justify-between">
            <button disabled={preparing} onClick={() => setStep(1)} className="brut-btn px-4 py-2 bg-white">← Back</button>
            <button disabled={preparing} onClick={() => { if (!form.name.trim()) return toast.error('Name required'); setStep(3); }} className="brut-btn px-6 py-3 bg-[#FFE156]">Continue →</button>
          </div>
        </div>
      ) : step === 3 ? (
        <div className="space-y-4">
          <h2 className="font-comic text-3xl">Choose your category</h2>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {categories.map(c => (
              <button key={c.id} onClick={() => { setForm(f => ({ ...f, category: c.id })); }}
                className={`brut-btn py-3 ${form.category === c.id ? 'is-pink bg-[#FF5DA2] text-white' : 'is-light bg-white'}`}>
                {c.emoji} {c.name}
              </button>
            ))}
          </div>
          <div className="flex justify-between">
            <button onClick={() => setStep(2)} className="brut-btn px-4 py-2 bg-white">← Back</button>
            <button onClick={() => { setStep(4); }} className="brut-btn px-6 py-3 bg-[#FFE156]">Continue →</button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <h2 className="font-comic text-3xl">Choose your target rank</h2>
          <div className="grid sm:grid-cols-2 gap-3">
            <div className="brut p-4 bg-[#FFE156]">
              <div className="text-[11px] font-bold uppercase">Current #1</div>
              <div className="font-comic text-2xl">{quote?.top5?.[0]?.name || 'Open slot'}</div>
              <div className="font-comic text-3xl">{money(quote?.top5?.[0]?.amount || 0)}</div>
            </div>
            <div className="brut p-4 bg-[#4DD4E6]">
              <div className="text-[11px] font-bold uppercase">Current #5</div>
              <div className="font-comic text-2xl">{quote?.top5?.[4]?.name || 'Open slot'}</div>
              <div className="font-comic text-3xl">{money(quote?.top5?.[4]?.amount || 0)}</div>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {[1, 2, 3, 4, 5].map(n => (
              <button key={n} onClick={() => { setTargetRank(n); }}
                className={`brut-btn px-4 py-3 ${targetRank === n ? 'is-pink bg-[#FF5DA2] text-white' : 'is-light bg-white'}`}>
                #{n}
              </button>
            ))}
          </div>
          {quote && (
            <div className="brut p-3 bg-black text-white text-sm font-bold">
              To take #{targetRank}: <span className="text-[#FFE156]">{money(quote.minBid)}</span>
            </div>
          )}
          <p className="text-sm font-semibold">Listing publishes your profile. You can review the optional boost before paying.</p>
          <div className="flex justify-between gap-3">
            <button onClick={() => setStep(3)} className="brut-btn px-4 py-2 bg-white">← Back</button>
            <button onClick={createListing} disabled={loading} className="brut-btn px-6 py-3 bg-[#A0F04D] text-lg">
              {loading ? 'Setting up...' : 'List & review boost →'}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function RankCardModal({ listing, onClose, onAddMoney }) {
  const { money } = useMoney();
  if (!listing) return null;
  const rank = listing.newRank || listing.categoryRank || listing.rank;
  const shareText = listing.name + ' is #' + rank + ' in ' + listing.category + ' on PayToTrend!';
  const pageUrl = window.location.origin + '/?profile=' + encodeURIComponent(listing.id) + '#leaderboard';
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(pageUrl);
      toast.success('Profile link copied');
    } catch { toast.error('Select the profile link to copy it manually.'); }
  };
  const share = async () => {
    if (!navigator.share) return copy();
    try { await navigator.share({ title: 'PayToTrend', text: shareText, url: pageUrl }); }
    catch (err) { if (err.name !== 'AbortError') await copy(); }
  };
  return (
    <Modal open onClose={onClose} title="Share rank card">
      <div className="share-poster">
        <Avatar listing={listing}/>
        <h3>{listing.name}</h3>
        <strong className="display">#{rank}</strong>
        <b>in {listing.category}</b>
        <p>{money(listing.raised)} in boosts · {compact(listing.views)} views</p>
      </div>
      <div className="share-actions">
        <button className="action pink" onClick={() => { onClose(); onAddMoney(listing); }}><Zap size={17}/> Boost</button>
        <button className="action" onClick={copy}><Copy size={16}/> Copy link</button>
        <button className="action" onClick={share}><Share2 size={16}/> Share</button>
      </div>
      <input className="w-full text-xs mt-4" aria-label="Profile link" readOnly onFocus={e => e.target.select()} value={pageUrl}/>
      <div className="flex justify-center gap-6 underline text-sm mt-3">
        <a target="_blank" rel="noreferrer" href={'https://twitter.com/intent/tweet?text=' + encodeURIComponent(shareText) + '&url=' + encodeURIComponent(pageUrl)}>X</a>
        <a target="_blank" rel="noreferrer" href={'https://www.linkedin.com/sharing/share-offsite/?url=' + encodeURIComponent(pageUrl)}>LinkedIn</a>
      </div>
    </Modal>
  );
}

function OvertakenModal({ note, onClose, onDefend }) {
  const { money } = useMoney();
  if (!note) return null;
  return (
    <Modal open={!!note} onClose={onClose} title="🚨 YOU JUST LOST #1">
      <div className="space-y-4">
        <div className="brut p-4 bg-[#FF5C4D] text-white">
          <div className="font-comic text-3xl">⚠️ YOU&apos;VE BEEN OVERTAKEN</div>
          <p className="text-sm font-bold mt-2">{note.challengerName} just took #1. You are now #{note.toRank}.</p>
        </div>
        <div className="brut p-4 bg-white space-y-1 text-sm font-bold">
          <div className="flex justify-between"><span>Current #1</span><span>{money(note.currentAmount)}</span></div>
          <div className="flex justify-between"><span>Defend #1</span><span>{money(note.defendTotal || note.defendAmount)}</span></div>
        </div>
        <button onClick={onDefend} className="brut-btn w-full py-3 bg-[#FF5DA2] text-white text-lg">🔥 DEFEND #1</button>
      </div>
    </Modal>
  );
}

const allProfiles = { category: 'all', query: '' };

function readLocal(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
  catch { return fallback; }
}

function App() {
  const { user, login, logout } = useAuth();
  const [categories, setCategories] = useState([]);
  const [stats, setStats] = useState({});
  const [eventRefresh, setEventRefresh] = useState(0);
  const [activity, setActivity] = useState([]);
  const [rankings, setRankings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [filter, setFilter] = useState(allProfiles);
  const [saved, setSaved] = useState([]);
  const baseline = useRef(null);
  const requestId = useRef(0);
  const sharedProfile = useRef(null);

  const [submitOpen, setSubmitOpen] = useState(false);
  const [challenge, setChallenge] = useState(null);
  const [investTarget, setInvestTarget] = useState(null);
  const [rankCard, setRankCard] = useState(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [authReason, setAuthReason] = useState('');
  const [pending, setPending] = useState(null);
  const [overtaken, setOvertaken] = useState(null);

  const reload = useCallback(async () => {
    const id = ++requestId.current;
    try {
      const [board, cats, totals, events] = await Promise.all([
        api('/rankings?category=all&limit=1000'), api('/categories'), api('/stats'), api('/activity'),
      ]);
      if (id !== requestId.current) return;
      const counts = new Map();
      const above = new Map();
      const snapshot = {};
      const items = board.rankings.map(item => {
        const categoryRank = (counts.get(item.category) || 0) + 1;
        counts.set(item.category, categoryRank);
        const nextScore = above.get(item.category);
        above.set(item.category, item.score);
        const previous = baseline.current?.[item.id];
        snapshot[item.id] = { rank: item.rank, categoryRank };
        return {
          ...item, categoryRank, nextScore,
          change: previous ? previous.rank - item.rank : 0,
          categoryChange: previous ? previous.categoryRank - categoryRank : 0,
        };
      });
      try { localStorage.setItem('ptt_ranks', JSON.stringify(snapshot)); } catch {}
      setRankings(items);
      setCategories(cats.categories);
      setStats(totals);
      setActivity(events.activity);
      setError(false);
      if (sharedProfile.current) {
        const profile = items.find(item => item.id === sharedProfile.current);
        sharedProfile.current = null;
        if (profile) setRankCard(profile);
        else toast.error('This profile is no longer on the board.');
      }
    } catch {
      if (id === requestId.current) setError(true);
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const stored = readLocal('ptt_saved', []);
    if (Array.isArray(stored)) setSaved(stored);
    baseline.current = readLocal('ptt_ranks', {});
    sharedProfile.current = new URLSearchParams(window.location.search).get('profile');
    reload();
    const timer = setInterval(() => { if (!document.hidden) reload(); }, 12000);
    return () => { clearInterval(timer); requestId.current++; };
  }, [reload]);

  const toggleSave = id => {
    const removing = saved.includes(id);
    const next = removing ? saved.filter(value => value !== id) : [...saved, id];
    setSaved(next);
    try {
      localStorage.setItem('ptt_saved', JSON.stringify(next));
      toast.success(removing ? 'Removed from saved' : 'Saved on this device');
    } catch { toast.info('Saved changes will only last for this visit.'); }
  };

  useEffect(() => {
    if (!user) { setOvertaken(null); return; }
    api('/me/notifications').then(d => {
      const unread = (d.notifications || []).find(n => !n.read && n.type === 'OVERTAKEN');
      if (unread && !sharedProfile.current && !new URLSearchParams(location.search).has('profile')) setOvertaken(unread);
    }).catch(() => { });
  }, [user]);

  const askLogin = (reason, action) => {
    setAuthReason(reason);
    setPending(action || null);
    setAuthOpen(true);
  };

  const openList = (holder = null, authedUser) => {
    const u = authedUser || user;
    if (!u) return askLogin('Log in to start trending and fight for #1.', { type: 'submit', holder });
    setChallenge(holder);
    setSubmitOpen(true);
  };

  const mineIn = (cat, ownerId) => rankings.find(l => l.category === cat && l.ownerId === ownerId);

  const openBoost = (listing, authedUser) => {
    if (!listing) return openList(null, authedUser);
    const u = authedUser || user;
    const mine = u?.id && listing.ownerId === u.id;
    setInvestTarget({ listing, targetRank: 1, mode: mine ? 'SELF_PAY' : 'FAN' });
  };

  const openCompete = (holder, authedUser) => {
    const u = authedUser || user;
    if (!u) return askLogin('Log in to take this rank with your own profile.', { type: 'take', holder });
    if (!holder) return openList(null, u);
    const cat = holder?.category || 'instagram';
    const mine = mineIn(cat, u.id);
    if (mine) {
      setInvestTarget({ listing: mine, targetRank: holder?.rank || 1, mode: 'SELF_PAY' });
      return;
    }
    setChallenge(holder);
    setSubmitOpen(true);
  };

  const onAuthed = (token, u) => {
    login(token, u);
    setAuthOpen(false);
    if (pending?.type === 'boost') openBoost(pending.listing, u);
    if (pending?.type === 'take') openCompete(pending.holder, u);
    if (pending?.type === 'submit') openList(pending.holder || null, u);
    setPending(null);
  };

  const afterMoney = listing => {
    setEventRefresh(i => i + 1);
    setFilter({ category: listing.category, query: '' });
    setRankCard(listing);
    reload();
  };

  const onBoard = () => setFilter(allProfiles);
  const add = () => openList(null);

  return (
    <div className="home">
      <Header user={user} onLogin={() => askLogin('Log in to manage your profiles and boosts.')}
        onLogout={async () => { await logout(); toast.success('Logged out'); }}
        onSubmit={add} onBoard={onBoard} count={saved.length}
        onSaved={() => setFilter({ category: 'saved', query: '' })}/>
      <Hero onSubmit={add} onBoard={onBoard}/>
      <Ticker activity={activity}/>
      <Events refreshKey={eventRefresh}/>
      <Leaderboard rankings={rankings} categories={categories} loading={loading} error={error} onRetry={reload}
        user={user} saved={saved} filter={filter} onFilter={setFilter} onSave={toggleSave}
        onSubmit={openList} onBoost={openBoost} onCompete={openCompete} onShare={setRankCard}/>
      <HowItWorks stats={stats} onSubmit={add}/>

      <SubmitModal
        open={submitOpen}
        onClose={() => setSubmitOpen(false)}
        categories={categories}
        user={user}
        challenge={challenge}
        onNeedLogin={() => { setSubmitOpen(false); askLogin('You need to log in to start trending.', { type: 'submit', holder: challenge }); }}
        onCreated={(listing, targetRank) => {
          setSubmitOpen(false);
          setFilter({ category: listing.category, query: '' });
          setInvestTarget({ listing, targetRank, mode: 'SELF_PAY' });
          reload();
        }}
      />
      <InvestModal
        open={!!investTarget}
        onClose={() => setInvestTarget(null)}
        listing={investTarget?.listing}
        targetRank={investTarget?.targetRank || 1}
        mode={investTarget?.mode || 'SELF_PAY'}
        user={user}
        onSignIn={() => {
          const listing = investTarget.listing;
          setInvestTarget(null);
          askLogin('Sign in to show your name or use your wallet.', { type: 'boost', listing });
        }}
        onDone={afterMoney}
      />
      <RankCardModal onClose={() => {
        setRankCard(null);
        if (new URLSearchParams(location.search).has('profile')) history.replaceState(null, '', '/#leaderboard');
      }} listing={rankCard} onAddMoney={(l) => openBoost(l)} />
      <OvertakenModal
        note={overtaken}
        onClose={async () => {
          try { await api('/me/notifications/read', { method: 'POST', body: { id: overtaken?.id } }); } catch (e) { }
          setOvertaken(null);
        }}
        onDefend={async () => {
          try { await api('/me/notifications/read', { method: 'POST', body: { id: overtaken?.id } }); } catch (e) { }
          const listing = rankings.find(l => l.id === overtaken?.listingId && l.ownerId === user?.id);
          setOvertaken(null);
          if (listing) setInvestTarget({ listing, targetRank: 1, mode: 'SELF_PAY' });
          else openList(null);
        }}
      />
      <AuthModal open={authOpen} onClose={() => setAuthOpen(false)} onAuthed={onAuthed} reason={authReason} />
    </div>
  );
}

export default App;
