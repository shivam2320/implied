import './globals.css';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Implied · Prediction Market Intelligence',
  description: 'Transparent Polymarket analytics — observed, derived and fitted market-implied measurements without trading recommendations.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
