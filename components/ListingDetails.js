'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Check, ChevronLeft, ChevronRight, Copy, Expand, Pencil, Sparkles, X } from 'lucide-react';
import { toast } from 'sonner';
import { api, useAuth } from '@/lib/client';
import { profileLink } from '@/lib/profile-link';
import ListingFields from './ListingFields';
import { Crown, Zap } from 'lucide-react';
import { formatMoney } from '@/lib/money';

function Boosters({ rows = [] }) {
  const [expanded, setExpanded] = useState(false);
  return <section className="booster-board" aria-label="Who boosted">
    <h2><Zap size={21} fill="#ff60aa"/>Who boosted</h2>
    {!rows.length ? <p>No paid boosts yet.</p> : <>
      <ol>
        {rows.slice(0, expanded ? rows.length : 3).map(({name, owner, amount}, i) =>
          <li key={i}>
            {i === 0 ? <Crown size={23} fill="#ffdf38"/> : <span>#{i + 1}</span>}
            <div>
              {i === 0 && <small>Top booster</small>}
              {name?.startsWith('@')
                ? <a href={'https://www.instagram.com/'+encodeURIComponent(name.slice(1))+'/'} target="_blank" rel="noopener noreferrer">{name}</a>
                : name || 'Anonymous'}
              {owner && <small>Listing owner</small>}
            </div>
            <strong>{formatMoney(amount, 'INR')}</strong>
          </li>)}
      </ol>
      {rows.length > 3 && <button className="listing-link" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
        {expanded ? 'Show fewer' : 'Show all ' + rows.length}
      </button>}
    </>}
  </section>;
}

function Gallery({ listing, photos }) {
  const [index,setIndex] = useState(0);
  const [failed,setFailed] = useState(false);
  const items = photos.length ? photos : listing.image && !failed ? [{src:listing.image}] : [];
  const active = items[index] || items[0];
  if (!active) return null;
  const next = amount => setIndex(i=>(i+amount+items.length)%items.length);
  return <div className="listing-gallery">
    <figure>
      <div className="listing-stage">
        <img src={active.src} alt={active.caption || listing.name + ' photo ' + (index+1)}
          referrerPolicy="no-referrer" onError={()=>setFailed(true)}/>
        {items.length>1 && <>
          <button aria-label="Previous photo" onClick={()=>next(-1)}><ChevronLeft/></button>
          <button aria-label="Next photo" onClick={()=>next(1)}><ChevronRight/></button>
        </>}
      </div>
      {active.caption && <figcaption>{active.caption}</figcaption>}
    </figure>
    {items.length>1 && <div className="listing-thumbs">
      {items.map((photo,i)=><button key={i} aria-label={'Photo '+(i+1)} aria-pressed={i===index} onClick={()=>setIndex(i)}>
        <img alt="" src={photo.src}/>
      </button>)}
    </div>}
  </div>;
}

export function ListingDetails({ listing, modal=false, editOnLoad=false }) {
  const { user } = useAuth();
  const owner = !!user && user.id === listing.ownerId;
  const [details,setDetails] = useState(listing.showcase);
  const [draft,setDraft] = useState(editOnLoad ? listing.showcase : null);
  const [busy,setBusy] = useState(false);
  const [saving,setSaving] = useState(false);
  const [copyFailed,setCopyFailed] = useState('');
  const [copied,setCopied] = useState(false);
  const product = listing.network==='product' || listing.category==='products';
  const link = profileLink(listing);
  const path = '/p/' + encodeURIComponent(listing.slug);
  const editing = owner && !!draft;
  const endpoint = '/listings/' + encodeURIComponent(listing.slug) + '/details';
  const sections = [
    [product?'About the product':'About', details.about],
    [product?'How it works':'How I work', details.process],
    [product?'Meet the maker':'Behind the work', details.maker],
  ].filter(([,value])=>value);
  async function save() {
    setSaving(true);
    try {
      const result = await api(endpoint,{method:'PATCH',body:draft});
      setDetails(result.showcase);
      setDraft(null);
      if (!modal && window.location.search) window.history.replaceState(window.history.state,'',path);
      toast.success('Your page is updated.');
    } catch (e) { toast.error(e.message); }
    finally { setSaving(false); }
  }
  async function copy() {
    const url = window.location.origin + path;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(()=>setCopied(false),2200);
    } catch { setCopyFailed(url); }
  }
  return <article className="listing-sheet">
    <header className="listing-top">
      <div className="listing-kicker"><Sparkles size={16} fill="#ffdf38"/> {listing.category}</div>
      <h1>{listing.name}</h1>
      {listing.displayName && listing.displayName !== listing.name && <b>{listing.displayName}</b>}
      {listing.tagline && <p>{listing.tagline}</p>}
    </header>
    <div className="listing-body">
      {editing ? <>
        <h2>Edit your page</h2>
        <ListingFields product={product} value={draft} onChange={setDraft} busy={busy||saving} setBusy={setBusy}/>
        <div className="listing-tools">
          <button className="listing-btn primary" disabled={busy||saving} onClick={save}>{saving?'Saving…':'Save changes'}</button>
          <button className="listing-btn" disabled={saving||busy} onClick={()=>{setDraft(null);if (!modal && window.location.search) window.history.replaceState(window.history.state,'',path);}}>Cancel</button>
        </div>
      </> : <>
        <div className="listing-tools">
          {link && <a className="listing-btn primary" href={link} target="_blank" rel="noopener noreferrer"
            onClick={()=>api('/listings/'+listing.id+'/click',{method:'POST'}).catch(()=>{})}>
            {product?'Visit product':listing.network==='instagram'?'Visit Instagram':'Visit website'}<ArrowUpRight size={18}/>
          </a>}
          {modal && <a className="listing-btn" href={path}><Expand size={16}/>Full page</a>}
          <button className="listing-btn" onClick={copy}>{copied?<Check size={16}/>:<Copy size={16}/>}{copied?'Copied':'Copy link'}</button>
          {owner && <button className="listing-btn edit" onClick={()=>setDraft(details)}><Pencil size={16}/>Edit page</button>}
        </div>
        {copyFailed && <input aria-label="Page link" readOnly className="listing-url" value={copyFailed} onFocus={e=>e.target.select()}/>}
        <div className="listing-story" data-split={!!sections.length && !!(details.photos.length || listing.image)}>
          <Gallery key={details.revision} listing={listing} photos={details.photos}/>
          {!!sections.length && <div className="listing-sections">
            {sections.map(([title,text])=><section key={title}><h2>{title}</h2><p>{text}</p></section>)}
          </div>}
        </div>
        {!sections.length && !details.photos.length && owner && <p>Use Edit page to tell your story and add photos.</p>}
        <Boosters rows={listing.boosters}/>
      </>}
    </div>
  </article>;
}

export default function ListingDialog({ item, close }) {
  const dialog = useRef(null);
  const [data,setData] = useState(null);
  const [error,setError] = useState('');
  useEffect(()=>{
    const node = dialog.current;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    node.showModal();
    let active = true;
    api('/listings/'+encodeURIComponent(item.slug)+'/details')
      .then(d=>{ if(active) setData(d.listing); })
      .catch(e=>{ if(active) setError(e.message); });
    return ()=>{active=false; node.close(); document.body.style.overflow=prev;};
  },[item.slug]);
  return <dialog aria-label={item.name+' details'} className="listing-dialog" ref={dialog}
    onCancel={close} onClick={e=>{if(e.target===dialog.current)close();}}>
    <div className="listing-inner">
      <button className="listing-close" aria-label="Close details" onClick={close}><X size={21}/></button>
      {data ? <ListingDetails listing={data} modal/> : <p className="listing-loading" role="status">{error||'Loading details…'}</p>}
    </div>
  </dialog>;
}
