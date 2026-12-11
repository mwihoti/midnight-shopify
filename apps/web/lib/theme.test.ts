import { describe, expect, it } from 'vitest';

import { THEME_COOKIE, oppositeTheme, parseTheme, themeCookieString } from './theme';

describe('theme', () => {
  it('parses only known themes', () => {
    expect(parseTheme('dark')).toBe('dark');
    expect(parseTheme('light')).toBe('light');
    expect(parseTheme('solarized')).toBeUndefined();
    expect(parseTheme(undefined)).toBeUndefined();
    expect(parseTheme(null)).toBeUndefined();
  });

  it('toggles', () => {
    expect(oppositeTheme('dark')).toBe('light');
    expect(oppositeTheme('light')).toBe('dark');
  });

  it('writes a non-sensitive, site-wide, lax cookie', () => {
    const cookie = themeCookieString('dark');
    expect(cookie.startsWith(`${THEME_COOKIE}=dark;`)).toBe(true);
    expect(cookie).toContain('Path=/');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).not.toMatch(/HttpOnly/i);
  });
});
