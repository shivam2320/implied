import './globals.css';
import type { Metadata } from 'next';

const title = 'Implied · Prediction Market Intelligence';
const description =
  'See the odds behind Bitcoin. Explore market-implied probabilities, price ranges and positioning.';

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
