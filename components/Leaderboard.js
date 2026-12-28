'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, BadgeCheck, BriefcaseBusiness, Crown, Eye, Flame, Heart, Instagram,
  MousePointerClick, Package, Palette, Rocket, Search, Share2, Sparkles, Swords, Trophy, X, Zap } from 'lucide-react';
import ListingDialog from './ListingDetails';
import { profileLink } from '@/lib/profile-link';
import { LiveCount } from './Presence';
import { api, compact } from '@/lib/client';
import { useMoney } from '@/lib/currency';

const icons = { all: Flame, instagram: Instagram, creators: Sparkles, artists: Palette,
  startups: Rocket, businesses: BriefcaseBusiness, products: Package };
const examples = [
  { name: 'Studio Orbit', category: 'creators', tagline: 'Motion design and playful 3D art', raised: 1500 },
  { name: 'Pocket Garden', category: 'startups', tagline: 'A little green for every desk', raised: 1250 },
  { name: 'Mira Makes', category: 'artists', tagline: 'Prints, portraits and tiny comics', raised: 900 },
].map((item, i) => ({ ...item, id: item.category, rank: i+1, example: true }));

const seen = new Set();

export function Avatar({ listing }) {
  const [failed, setFailed] = useState(false);
  const Icon = icons[listing.category] || Sparkles;
  return (
    <span className="avatar" data-category={listing.category}>
      {listing.image && !failed
        ? <img src={listing.image} onError={() => setFailed(true)} loading="lazy" alt="" />
        : <Icon size={30} strokeWidth={2.3} />}
    </span>
  );
}

function Row({ item, onDetails, mine, saved, onSave, onBoost, onCompete, onShare }) {
  const { money } = useMoney();
  const ref = useRef(null);
  const link = profileLink(item);
  useEffect(() => {
    if (item.example || seen.has(item.id)) return;
    const observer = new IntersectionObserver(entries => {
      if (!entries[0].isIntersecting || seen.has(item.id)) return;
      observer.disconnect();
      seen.add(item.id);
      api('/listings/' + item.id + '/view', { method: 'POST' }).catch(() => seen.delete(item.id));
    });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [item.id, item.example]);

  return (
    <article className="rank-row" data-place={item.rank} ref={ref}>
      <div className="position display">
        {item.rank === 1 && <Crown fill="#ffcf25" strokeWidth={2.6} size={23}/>}#{item.rank}
      </div>
      <Avatar listing={item}/>
      <div className="identity">
        <h3>{item.slug && !item.example ? <button className="detail-name" aria-haspopup="dialog"
          onClick={()=>onDetails(item)}>{item.name}</button> : item.name}{item.verified && <BadgeCheck aria-label="Verified" size={18} fill="#63eff8"/>}</h3>
        <p>{[item.displayName !== item.name && item.displayName, item.tagline].filter(Boolean).join(' · ')}</p>
        {item.topBooster && <button className="booster-chip" aria-haspopup="dialog" onClick={()=>onDetails(item)}>
          <Crown size={15} fill="#ffdf38"/> Top booster · {item.topBooster.name || 'Anonymous'}{item.topBooster.owner && ' (owner)'}
        </button>}
        <div className="meta">
          <b>{item.category}</b>
          {!item.example && <>
            {item.slug && <button className="detail-trigger" aria-haspopup="dialog" onClick={()=>onDetails(item)}>View details</button>}
            <span><Eye size={14}/> {compact(item.views)} views</span>
            <span><MousePointerClick size={14}/> {compact(item.clicks)} clicks</span>
            {link && <a href={link} target="_blank" rel="noopener noreferrer"
              onClick={() => api('/listings/' + item.id + '/click', { method: 'POST' }).catch(() => {})}>
              Visit <ArrowUpRight size={14}/>
            </a>}
          </>}
        </div>
      </div>
      <div className="score"><strong>{money(item.raised)}</strong>
        <span>{item.change ? (item.change > 0 ? '↑ Up ' : '↓ Down ') + Math.abs(item.change) + ' since last visit' : 'Total boosts'}</span>
      </div>
      {!item.example && <div className="row-actions">
        <button className="action pink" onClick={() => onBoost(item)}><Zap size={17} fill="currentColor"/>{mine ? 'Rank up' : 'Boost'}</button>
        {!mine && <button className="icon-action" aria-label={'Compete with ' + item.name} title={'Compete for #' + Math.min(item.categoryRank, 5) + ' in ' + item.category}
          onClick={() => onCompete({ ...item, rank: Math.min(item.categoryRank, 5) })}><Swords size={19}/></button>}
        <button className="icon-action" aria-label={'Share ' + item.name} title="Share rank card" onClick={() => onShare(item)}><Share2 size={18}/></button>
        <button className="icon-action save" aria-label={'Save ' + item.name} title={saved ? 'Remove from saved' : 'Save profile'} aria-pressed={saved}
          onClick={() => onSave(item.id)}><Heart size={20} fill={saved ? '#ff60aa' : 'none'}/></button>
      </div>}
      {!item.example && <div className="progress-line">
        {item.categoryRank === 1
          ? <span><Crown fill="#ffce23" size={17}/> #1 in {item.category}</span>
          : <>
            <span>#{item.categoryRank} in {item.category}</span>
            <progress aria-label={'Progress toward rank ' + (item.categoryRank - 1)} value={item.score} max={item.nextScore + 1}/>
            <span>₹{(item.nextScore + 1 - item.score).toLocaleString('en-IN')} to #{item.categoryRank - 1}</span>
          </>}
      </div>}
    </article>
  );
}

export default function Leaderboard({ rankings, categories, loading, error, onRetry, user, saved,
  filter, onFilter, onSubmit, onSave, onBoost, onCompete, onShare }) {
  const [selected,setSelected] = useState(null);
  const [preview, setPreview] = useState(false);
  const { category, query } = filter;
  const needle = query.trim().toLowerCase().replace(/^@/, '');
  const byCategory = category !== 'all' && category !== 'saved';
  const filtered = rankings.filter(item => {
    if (category === 'saved' && !saved.includes(item.id)) return false;
    if (byCategory && item.category !== category) return false;
    return [item.name, item.handle, item.displayName, item.tagline, item.website].join(' ').toLowerCase().includes(needle);
  });
  const showPreview = preview && !rankings.length && !needle && category === 'all';
  const tabs = [{ id: 'all', name: 'All' }, ...categories];
  return (
    <section id="leaderboard" className="wrap board">
      {selected && <ListingDialog item={selected} close={()=>setSelected(null)}/>}
      <div className="board-head">
        <div className="board-title">
          <Trophy className="cup" fill="#ffce23" strokeWidth={2.3}/>
          <h2 className="display">Leaderboard</h2>
          {!error && !loading && <LiveCount/>}
        </div>
        <div className="searchbox">
          <Search size={19} strokeWidth={2.6} />
          <input aria-label="Search profiles" value={query} onChange={e => onFilter({ category, query: e.target.value })} placeholder="Search profiles..." />
          {query && <button aria-label="Clear search" onClick={() => onFilter({ category, query: '' })}><X size={18}/></button>}
        </div>
      </div>
      <div className="filters">
        {tabs.map(tab => {
          const Icon = icons[tab.id] || Sparkles;
          return <button key={tab.id} aria-pressed={category === tab.id} onClick={() => onFilter({ category: tab.id, query })}>
            <Icon size={17} strokeWidth={2.5}/>{tab.name}
          </button>;
        })}
        <button aria-pressed={category === 'saved'} onClick={() => onFilter({ category: 'saved', query })}>
          <Heart size={16} fill={saved.length ? '#ff60aa' : 'none'}/> Saved{saved.length > 0 && ' (' + saved.length + ')'}
        </button>
      </div>
      {loading ? <div className="notice" role="status">Loading rankings…</div> :
        error ? <div className="notice" role="alert">Couldn’t refresh rankings. <button onClick={onRetry}>Try again</button></div> : null}
      {!loading && !error && !filtered.length && !showPreview && (
        <div className="empty">
          {needle ? <>
            <Search size={34}/><h3>No matching profiles</h3>
            <button className="action" onClick={() => onFilter({ category: 'all', query: '' })}>Show all profiles</button>
          </> : category === 'saved' ? <>
            <Heart fill="#ff60aa" size={36}/><h3>Keep your favorites close</h3>
            <p>Tap the heart on any profile to save it on this device.</p>
            <button className="action" onClick={() => onFilter({ category: 'all', query: '' })}>Explore profiles</button>
          </> : <>
            <Crown fill="#ffce23" size={40}/><h3>The top spot is open!</h3>
            <p>Be the first to join {byCategory ? 'this category' : 'the leaderboard'}.</p>
            <div className="actions">
              <button className="action pink" onClick={() => onSubmit(byCategory ? { category } : null)}>Add your profile <ArrowUpRight size={17}/></button>
              {!byCategory && <button className="example-button" onClick={() => setPreview(true)}>See an example</button>}
            </div>
          </>}
        </div>
      )}
      {showPreview && <div className="notice">Example rankings · Sample data <button onClick={() => setPreview(false)}>Close example</button></div>}
      <div className="rows">
        {(showPreview ? examples : filtered).map(item => <Row onDetails={setSelected} key={item.id}
          item={byCategory ? { ...item, rank: item.categoryRank, change: item.categoryChange } : item}
          mine={!!user && user.id === item.ownerId} saved={saved.includes(item.id)}
          onSave={onSave} onShare={onShare} onBoost={onBoost} onCompete={onCompete}/>)}
      </div>
    </section>
  );
}
