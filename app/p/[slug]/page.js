import { cache } from 'react';
import { notFound } from 'next/navigation';
import { ArrowLeft, Zap } from 'lucide-react';
import { getDb } from '@/lib/db';
import { publicPage } from '@/lib/showcase.mjs';
import { ListingDetails } from '@/components/ListingDetails';

export const dynamic = 'force-dynamic';

const load = cache(async slug => {
  const listing = await publicPage(await getDb(), slug);
  if (!listing) notFound();
  return listing;
});

export async function generateMetadata({ params }) {
  const listing = await load((await params).slug);
  return { title: listing.name + ' · PayToTrend', description: listing.tagline || listing.showcase.about?.slice(0,155) };
}

export default async function Page({ params, searchParams }) {
  const listing = await load((await params).slug);
  return <main className="home listing-page">
    <nav>
      <a className="brand" href="/"><Zap fill="#ffdf38" size={28}/>PayToTrend</a>
      <a className="listing-link" href="/#leaderboard"><ArrowLeft size={17}/>Leaderboard</a>
    </nav>
    <ListingDetails listing={listing} editOnLoad={(await searchParams).edit === '1'}/>
  </main>;
}
