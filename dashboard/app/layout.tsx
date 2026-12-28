import './globals.css';
import './research-theme.css';
import './product.css';
import { ThemeProvider } from '@/components/research/ThemeProvider';
import type { Metadata } from 'next';
import { GeistSans } from 'geist/font/sans';
import { GeistMono } from 'geist/font/mono';

const title = 'Implied | Market-implied intelligence';
const description =
  'Research how risk is priced in prediction markets and across options exchanges. Inspect market-implied probabilities and the evidence behind your next research note.';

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
    <html lang="en" suppressHydrationWarning>
      <body className={`${GeistSans.variable} ${GeistMono.variable}`}><script dangerouslySetInnerHTML={{ __html: "try{var t=localStorage.getItem('implied-theme');if(t==='light'||t==='dark')document.documentElement.dataset.theme=t}catch(e){}" }} /><ThemeProvider>{children}</ThemeProvider></body>
    </html>
  );
}
