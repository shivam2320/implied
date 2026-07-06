import './globals.css';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Implied · Prediction Market Intelligence',
  description: 'Prediction-market intelligence & flow — repricing, sentiment, support/resistance, smart money.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
