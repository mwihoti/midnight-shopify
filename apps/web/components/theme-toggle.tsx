'use client';

import { Button } from '@veilcommerce/ui';
import { Moon, Sun } from 'lucide-react';
import { useCallback, useEffect, useSyncExternalStore } from 'react';

import { THEME_CLASS, oppositeTheme, themeCookieString, type Theme } from '@/lib/theme';

function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  for (const cls of Object.values(THEME_CLASS)) if (cls) root.classList.remove(cls);
  const cls = THEME_CLASS[theme];
  if (cls) root.classList.add(cls);
}

/** The <html> class list is the single source of truth; observe it instead of mirroring state. */
function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  return () => observer.disconnect();
}

function getSnapshot(): Theme {
  return document.documentElement.classList.contains('dark') ? 'dark' : 'light';
}

export interface ThemeToggleProps {
  /** Theme the server rendered from the cookie; undefined means "no preference stored". */
  initialTheme: Theme | undefined;
}

export function ThemeToggle({ initialTheme }: ThemeToggleProps) {
  const getServerSnapshot = useCallback((): Theme => initialTheme ?? 'light', [initialTheme]);
  const theme = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  useEffect(() => {
    // No stored preference: follow the OS until the user picks one. DOM-only, no React state.
    if (initialTheme) return;
    if (window.matchMedia('(prefers-color-scheme: dark)').matches) applyTheme('dark');
  }, [initialTheme]);

  const next = oppositeTheme(theme);

  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={`Switch to ${next} mode`}
      aria-pressed={theme === 'dark'}
      title={`Switch to ${next} mode`}
      onClick={() => {
        applyTheme(next);
        document.cookie = themeCookieString(next);
      }}
    >
      {theme === 'dark' ? <Sun aria-hidden /> : <Moon aria-hidden />}
    </Button>
  );
}
