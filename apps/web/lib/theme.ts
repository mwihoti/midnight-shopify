/**
 * Dark-mode support. The design system switches palettes on a `.dark` class on `<html>`
 * (`@custom-variant dark` in @veilcommerce/ui). We persist the choice in a cookie so the server
 * can render the right class on first paint (no flash) without any inline script, which keeps
 * the CSP baseline clean. When no cookie is set the client follows `prefers-color-scheme`.
 */

export const THEMES = ['light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];

export const THEME_COOKIE = 'vc-theme';
export const THEME_CLASS: Record<Theme, string | undefined> = {
  light: undefined,
  dark: 'dark',
};

const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

export function parseTheme(value: string | undefined | null): Theme | undefined {
  return (THEMES as readonly string[]).includes(value ?? '') ? (value as Theme) : undefined;
}

export function oppositeTheme(theme: Theme): Theme {
  return theme === 'dark' ? 'light' : 'dark';
}

/** `document.cookie` assignment string. No secrets, so no HttpOnly; SameSite=Lax; one year. */
export function themeCookieString(theme: Theme): string {
  return `${THEME_COOKIE}=${theme}; Path=/; Max-Age=${ONE_YEAR_SECONDS}; SameSite=Lax`;
}
