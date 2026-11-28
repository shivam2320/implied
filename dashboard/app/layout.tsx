import './globals.css';
import type { Metadata } from 'next';

const title = 'Implied · Prediction Markets + Options';
const description =
  'Crypto intelligence from prediction markets and options. Explore implied probabilities, distributions, price ranges and tails.';

export const metadata: Metadata = {
  metadataBase: new URL('https://www.implied.live'),
  title,
  description,
  openGraph: {
    type: 'website',
    url: '/',
    siteName: 'Implied',
    title,
    description,
  },
  twitter: {
    card: 'summary',
    title,
    description,
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
