import sharp from 'sharp';
import { fail } from './settlement.mjs';
import { supporters } from './boosters.mjs';

function field(value, max) {
  if (value == null) return '';
  if (typeof value !== 'string' || value.length > max) fail(400, 'Check the length of your page details.');
  return value.trim();
}

// Decode and re-encode only local raster uploads. This also strips location and EXIF data.
async function photo(src) {
  if (typeof src !== 'string' || src.length > 520000 || !/^data:image\/(jpeg|png|webp);base64,/.test(src))
    fail(400, 'Choose a smaller JPG, PNG or WebP photo.');
  try {
    const img = sharp(Buffer.from(src.slice(src.indexOf(',') + 1), 'base64'), { limitInputPixels: 16000000 });
    const info = await img.metadata();
    if (!['jpeg','png','webp'].includes(info.format)) throw new Error();
    const bytes = await img.rotate().resize(1280,1280,{fit:'inside',withoutEnlargement:true})
      .webp({quality:82}).toBuffer();
    if (bytes.length > 380000) throw new Error();
    return 'data:image/webp;base64,' + bytes.toString('base64');
  } catch {
    fail(400, 'Could not process this photo. Choose a smaller JPG, PNG or WebP.');
  }
}

export async function prepareShowcase(input = {}, previous = null) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, 'Invalid page details.');
  const pictures = input.photos ?? [];
  if (!Array.isArray(pictures) || pictures.length > 4) fail(400, 'Add up to four photos.');
  const data = {
    about: field(input.about, 1600), process: field(input.process, 1600),
    maker: field(input.maker, 600), photos: [], revision: (previous?.revision || 0) + 1,
  };
  for (const item of pictures) {
    if (!item || typeof item.src !== 'string') fail(400, 'Invalid photo.');
    const kept = previous?.photos?.some(p => p.src === item.src);
    data.photos.push({ src: kept ? item.src : await photo(item.src), caption: field(item.caption, 120) });
  }
  return data;
}

export async function publicPage(db, slug) {
  const listing = await db.collection('listings').findOne({ slug, status: 'APPROVED' }, {
    projection: { _id:0, id:1, slug:1, ownerId:1, category:1, network:1, name:1, displayName:1,
      image:1, handle:1, website:1, tagline:1, description:1, showcase:1, totalRaised:1, verified:1 },
  });
  if (!listing) return null;
  const { description, ...page } = listing;
  page.boosters = (await supporters(db, [listing.id])).map(({name, owner, amount}) => ({name, owner, amount}));
  page.showcase ??= { revision:0, about:description !== page.tagline ? description || '' : '', photos:[] };
  return page;
}
