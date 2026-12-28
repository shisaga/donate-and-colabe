'use client';
import { ImagePlus, X, ArrowLeft } from 'lucide-react';
import { toast } from 'sonner';

async function compress(file) {
  if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size > 10000000)
    throw Error('Choose JPG, PNG or WebP files up to 10 MB.');
  const photo = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    for (const size of [1280, 1024, 800, 640]) {
      const factor = Math.min(1, size / Math.max(photo.width,photo.height));
      canvas.width = Math.max(1,Math.round(photo.width * factor));
      canvas.height = Math.max(1,Math.round(photo.height * factor));
      canvas.getContext('2d').drawImage(photo,0,0,canvas.width,canvas.height);
      const src = canvas.toDataURL('image/webp',.82);
      if (src.length <= 500000) return { src, caption:'' };
    }
    throw Error('Please choose a smaller photo.');
  } finally { photo.close(); }
}

export default function ListingFields({ product, value = {}, onChange, busy, setBusy }) {
  const photos = value.photos || [];
  const change = patch => onChange({ ...value, ...patch });
  async function add(event) {
    const files = [...event.target.files];
    event.target.value = '';
    if (!files.length) return;
    if (files.length + photos.length > 4) return toast.error('Choose up to four photos in total.');
    setBusy(true);
    try {
      const next = [...photos];
      for (const file of files) next.push(await compress(file));
      change({ photos:next });
    } catch (err) { toast.error(err.name === 'Error' ? err.message : 'This photo could not be opened. Try another file.'); }
    finally { setBusy(false); }
  }
  return <fieldset className="listing-fields" disabled={busy}>
    <p>These details will be public. Share only work and photos you have permission to publish.</p>
    {[
      ['about', product ? 'About the product' : 'About', product ? 'What did you build and who is it for?' : 'Introduce yourself, your team or your business.',1600],
      ['process', product ? 'How it works' : 'How I work', product ? 'Explain what someone does first and what happens next.' : 'Describe your process, tools or services.',1600],
      ['maker', product ? 'Meet the maker' : 'Behind the work', 'What inspired you to start?',600],
    ].map(([key,label,hint,max])=><label key={key}>
      <span>{label} <small>{(value[key] || '').length} / {max}</small></span>
      <textarea rows={3} placeholder={hint} maxLength={max} value={value[key] || ''} onChange={e=>change({ [key]:e.target.value })}/>
    </label>)}
    <div>
      <strong>{product ? 'Product photos' : 'Work samples'} · {photos.length}/4</strong>
      <p>The first photo is your cover. JPG, PNG or WebP, up to 10 MB each.</p>
    </div>
    {photos.map((photo,index)=><div key={index} className="listing-upload">
      <img src={photo.src} alt={'Photo '+(index+1)} />
      <div>
        <input aria-label={'Caption '+(index+1)} maxLength={120} placeholder="Describe this photo" value={photo.caption}
          onChange={e=>change({photos:photos.map((p,i)=>index===i?{...p,caption:e.target.value}:p)})}/>
        <div className="listing-tools">
          {index>0 && <button type="button" onClick={()=>change({photos:[photo,...photos.filter((_,i)=>i!==index)]})}><ArrowLeft size={15}/> Make cover</button>}
          <button type="button" onClick={()=>change({photos:photos.filter((_,i)=>i!==index)})}><X size={15}/> Remove</button>
        </div>
      </div>
    </div>)}
    {photos.length<4 && <label className="listing-drop">
      <ImagePlus size={24}/>{busy ? 'Preparing photos…' : 'Add photos'}
      <input aria-label="Add photos" className="sr-only" type="file" multiple accept="image/jpeg,image/png,image/webp" onChange={add}/>
    </label>}
  </fieldset>;
}
