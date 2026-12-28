import type { Metadata } from 'next';
import LandingPage from '@/components/landing/LandingPage';

const title = 'Implied | Market-implied intelligence';
const description = 'Research how risk is priced in prediction markets and across options exchanges. Inspect market-implied probabilities and the evidence behind your next research note.';

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: '/' },
  openGraph: { title, description, url: '/' },
  twitter: { card: 'summary', title, description },
};

export default function Page() {
  return <LandingPage />;
}
