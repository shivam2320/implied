import type { Metadata } from 'next';
import LandingPage from '@/components/landing/LandingPage';

const title = 'Implied · A quantitative perspective on crypto markets';
const description = 'Probability, volatility and market structure. Explore Implied’s models and connect with the team.';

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
