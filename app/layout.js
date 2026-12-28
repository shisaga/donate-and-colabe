import './globals.css';
import './home.css';
import './events.css';
import './listing.css';
import { Presence } from '@/components/Presence';
import Script from 'next/script';
import { Analytics } from '@vercel/analytics/react';
import { Toaster } from 'sonner';

export const metadata = {
  title: 'PayToTrend — Get seen. Get trending.',
  description: 'Discover creators, startups and products on the live leaderboard. List your profile, share your rank and see how fan boosts change the standings.',
};

export const viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  userScalable: true,
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <head>
        <link rel="preload" href="/fonts/anton.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
        <link rel="preload" href="/fonts/space-grotesk.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
      </head>
      <body>
        <Presence>{children}</Presence>
        <Toaster position="top-center" richColors />
        <Analytics />
        <Script src="https://checkout.razorpay.com/v1/checkout.js" strategy="lazyOnload" />
      </body>
    </html>
  );
}
