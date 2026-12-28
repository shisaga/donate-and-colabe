'use client';

import { useState } from 'react';
import {
  ArrowDown, ArrowUpRight, ChevronDown, Heart, LayoutDashboard, LogOut,
  Menu, Plus, Shield, Star, Users, Zap,
} from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from './ui/dropdown-menu';
import { useMoney } from '@/lib/currency';
import { compact } from '@/lib/client';

function Brand() {
  return (
    <a href="/" className="brand" aria-label="PayToTrend home">
      <span><Zap size={26} strokeWidth={3} fill="currentColor" /></span>
      PayToTrend
    </a>
  );
}

function CurrencySwitcher() {
  const { currency, currencies, setCurrency } = useMoney();
  return (
    <label className="currency">
      <select value={currency} onChange={e => setCurrency(e.target.value)} aria-label="Currency">
        {currencies.map(c => <option key={c.code} value={c.code}>{c.code}</option>)}
      </select>
      <ChevronDown size={14} strokeWidth={3} />
    </label>
  );
}

export function Header({ user, onLogin, onLogout, onSubmit, onSaved, onBoard, count }) {
  const links = (
    <>
      <a href="#leaderboard" onClick={onBoard}>Leaderboard</a>
      <a href="#events">Events</a>
      <a href="#how">How it works</a>
      <a href="#leaderboard" onClick={onSaved}><Heart size={16} fill={count ? '#ff60aa' : 'none'} /> Saved{count > 0 && ' (' + count + ')'}</a>
    </>
  );
  return (
    <header className="masthead">
      <div className="wrap">
        <Brand />
        <nav>{links}</nav>
        <div className="actions">
          <CurrencySwitcher />
          {!user && <button className="login" onClick={onLogin}>Log in</button>}
          <button className="action pink add" onClick={onSubmit}><Plus size={18} strokeWidth={3} /> Add profile</button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button aria-label="Open menu" className={user ? 'user-menu' : 'mobile-menu'}>
                {user ? (user.name || user.email)[0].toUpperCase() : <Menu />}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="nav-menu">
              <DropdownMenuItem asChild><a href="#leaderboard" onClick={onBoard}>Leaderboard</a></DropdownMenuItem>
              <DropdownMenuItem asChild><a href="#events">Events</a></DropdownMenuItem>
              <DropdownMenuItem asChild><a href="#how">How it works</a></DropdownMenuItem>
              <DropdownMenuItem asChild><a href="#leaderboard" onClick={onSaved}><Heart size={16}/> Saved ({count})</a></DropdownMenuItem>
              <DropdownMenuItem onSelect={onSubmit}><Plus size={16}/> Add profile</DropdownMenuItem>
              {user && <DropdownMenuItem asChild><a href="/dashboard"><LayoutDashboard size={16}/> My stats</a></DropdownMenuItem>}
              {user?.role === 'admin' && <DropdownMenuItem asChild><a href="/admin"><Shield size={16}/> Admin</a></DropdownMenuItem>}
              {user && <DropdownMenuItem onSelect={onLogout}><LogOut size={16}/> Log out</DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </header>
  );
}

export function Hero({ onSubmit, onBoard }) {
  const [burst, setBurst] = useState(0);
  return (
    <section className="spotlight" aria-labelledby="welcome-title">
      <div className="wrap">
        <div className="pitch">
          <div className="welcome-banner">
            <Star size={18} aria-hidden="true" fill="#ffdf38" strokeWidth={2.6}/>
            Welcome to PayToTrend
            <Star size={18} aria-hidden="true" fill="#ffdf38" strokeWidth={2.6}/>
          </div>
          <h1 id="welcome-title" className="display">Get seen.<br/><span>Get trending.</span></h1>
          <p><strong>Want more visibility?</strong> List your social handle, profile, product or startup. You and your fans can pay to boost your spot on the leaderboard.</p>
          <div className="actions">
            <button className="action dark" onClick={onSubmit}><Zap fill="currentColor" size={19}/> Add your profile</button>
            <a className="action" href="#leaderboard" onClick={onBoard}>Explore rankings <ArrowDown size={18} strokeWidth={3}/></a>
          </div>
        </div>
        <button className="mascot" aria-label="Celebrate with the star" onClick={() => setBurst(b => b + 1)}>
          <img src="/star.webp" alt="" width="1448" height="1086" fetchPriority="high" />
          {burst > 0 && <span key={burst} className="burst" aria-hidden="true">
            {Array.from({length: 12}, (_, i) => <Star key={i} fill={['#fff', '#ff60aa', '#67ebfa'][i % 3]} style={{'--angle': i * 30 + 'deg'}} />)}
          </span>}
        </button>
      </div>
    </section>
  );
}

function activityText(event, money) {
  if (event.eventType === 'ENTERED') return event.listingName + ' joined the board';
  if (event.eventType === 'SOCIAL_CLICK') return event.listingName + ' got a profile click';
  if (event.eventType === 'FAN') return event.listingName + ' got a fan boost of ' + money(event.amount);
  if (event.eventType === 'DEFENDED') return event.listingName + ' defended #1';
  return event.listingName + ' climbed the board';
}

export function Ticker({ activity }) {
  const { money } = useMoney();
  const [paused, setPaused] = useState(false);
  const items = activity.length
    ? activity.slice(0, 10).map(e => activityText(e, money))
    : ['Creators', 'Startups', 'Products', 'Artists', 'Businesses', 'Instagram'];
  const strip = Array.from({ length: Math.ceil(10 / items.length) }, () => items).flat();
  return (
    <button className="ticker" aria-label={paused ? 'Resume ticker' : 'Pause ticker'} aria-pressed={paused} onClick={() => setPaused(!paused)}>
      <span style={{ animationPlayState: paused ? 'paused' : 'running', animationDuration: strip.length * 3.5 + 's' }}>
        {[0, 1].map(copy => <span key={copy} aria-hidden={copy === 1}>
          {strip.map((item, i) => <b key={i}><Star size={20} fill="currentColor" />{item}</b>)}
        </span>)}
      </span>
    </button>
  );
}

const steps = [
  [Star, 'List your profile', 'Add a creator, startup, or product. Pick the category where you want to compete.'],
  [Zap, 'Boost your rank', 'Each payment adds to your total. Higher totals rank first. Ties go to the first profile to reach that amount.'],
  [Users, 'Rally your fans', 'Share your rank card. Fans can save your profile and pay to move it up the board. Rankings never reset.'],
];

export function HowItWorks({ stats, onSubmit }) {
  return (
    <>
      <section className="guide" id="how">
        <div className="wrap">
          <h2 className="display">How it works</h2>
          <div className="guide-grid">
            {steps.map(([Icon, title, desc], i) => (
              <article key={title}>
                <div><Icon size={30} strokeWidth={2.5}/><span className="display">0{i+1}</span></div>
                <h3>{title}</h3><p>{desc}</p>
              </article>
            ))}
          </div>
          <p>Payments buy visibility on PayToTrend. They go to the platform and don’t guarantee followers, likes, or clicks.</p>
          <button className="action dark" onClick={onSubmit}>Add your profile <ArrowUpRight size={20}/></button>
        </div>
      </section>
      <footer className="wrap ending">
        <Brand />
        {stats.totalListings > 0 && <span>{compact(stats.totalListings)} profiles · {compact(stats.totalViews)} views · {compact(stats.totalClicks)} clicks</span>}
        <a href="/dashboard">My stats</a>
        <a href="#leaderboard">Back to rankings ↑</a>
      </footer>
    </>
  );
}
