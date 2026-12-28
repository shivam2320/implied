'use client';
import { createContext, useContext, useEffect, useState } from 'react';

const ThemeContext = createContext<{ theme: 'dark' | 'light'; setTheme: (value: 'dark' | 'light') => void }>({ theme: 'dark', setTheme: () => {} });
export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, update] = useState<'dark' | 'light'>('dark');
  useEffect(() => {
    try { const saved = localStorage.getItem('implied-theme'); if (saved === 'light' || saved === 'dark') { update(saved); document.documentElement.dataset.theme = saved; } } catch { /* Storage can be unavailable in private or embedded contexts. */ }
  }, []);
  const setTheme = (value: 'dark' | 'light') => {
    update(value); document.documentElement.dataset.theme = value;
    try { localStorage.setItem('implied-theme', value); } catch { /* Theme still works in memory. */ }
  };
  return <ThemeContext.Provider value={{ theme, setTheme }}>{children}</ThemeContext.Provider>;
}
export const useTheme = () => useContext(ThemeContext);
