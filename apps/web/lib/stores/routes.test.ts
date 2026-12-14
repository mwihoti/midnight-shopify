import { describe, expect, it } from 'vitest';

import {
  NEW_STORE_PATH,
  SETTINGS_ERROR_MESSAGES,
  parsePublicSlugParam,
  parseSettingsFlags,
  parseStoreIdParam,
  publicStoreUrl,
  settingsErrorForStatus,
  storeSettingsPath,
} from './routes';

const ID = '0d3a4a7e-5f6b-4c8d-9e0f-1a2b3c4d5e6f';

describe('store paths', () => {
  it('builds the settings path with one-shot flags', () => {
    expect(NEW_STORE_PATH).toBe('/dashboard/stores/new');
    expect(storeSettingsPath(ID)).toBe(`/dashboard/${ID}/settings`);
    expect(storeSettingsPath(ID, { created: true })).toBe(`/dashboard/${ID}/settings?created=1`);
    expect(storeSettingsPath(ID, { saved: true })).toBe(`/dashboard/${ID}/settings?saved=1`);
    expect(storeSettingsPath(ID, { error: 'forbidden' })).toBe(
      `/dashboard/${ID}/settings?error=forbidden`,
    );
    expect(storeSettingsPath(ID, { created: false, saved: false })).toBe(
      `/dashboard/${ID}/settings`,
    );
  });

  it('reads the flags back and ignores unknown error codes', () => {
    expect(parseSettingsFlags({ created: '1' })).toEqual({
      created: true,
      saved: false,
      error: undefined,
    });
    expect(parseSettingsFlags({ saved: ['1', '0'], error: 'conflict' })).toEqual({
      created: false,
      saved: true,
      error: 'conflict',
    });
    expect(parseSettingsFlags({ error: '<script>' }).error).toBeUndefined();
    expect(parseSettingsFlags({ created: 'yes' }).created).toBe(false);
    for (const code of ['forbidden', 'not_found', 'conflict', 'failed'] as const) {
      expect(SETTINGS_ERROR_MESSAGES[code].length).toBeGreaterThan(10);
    }
  });

  it('maps API statuses of a failed status action to a flag', () => {
    expect(settingsErrorForStatus(403)).toBe('forbidden');
    expect(settingsErrorForStatus(404)).toBe('not_found');
    expect(settingsErrorForStatus(409)).toBe('conflict');
    expect(settingsErrorForStatus(500)).toBe('failed');
    expect(settingsErrorForStatus(503)).toBe('failed');
  });

  it('builds the public storefront URL without doubling slashes', () => {
    expect(publicStoreUrl('http://localhost:3000', 'acme-prints')).toBe(
      'http://localhost:3000/s/acme-prints',
    );
    expect(publicStoreUrl('https://shop.example/', 'acme')).toBe('https://shop.example/s/acme');
  });
});

describe('route parameters', () => {
  it('accepts UUIDs (lowercased) and refuses anything else', () => {
    expect(parseStoreIdParam(ID)).toBe(ID);
    expect(parseStoreIdParam(ID.toUpperCase())).toBe(ID);
    for (const bad of [undefined, '', 'new', '123', `${ID}x`, 'settings', '../etc']) {
      expect(parseStoreIdParam(bad)).toBeUndefined();
    }
  });

  it('accepts slug-shaped public segments exactly as written', () => {
    expect(parsePublicSlugParam('acme-prints')).toBe('acme-prints');
    expect(parsePublicSlugParam('abc')).toBe('abc');
    expect(parsePublicSlugParam('a'.repeat(63))).toBe('a'.repeat(63));
    for (const bad of [
      undefined,
      '',
      'ab',
      'a'.repeat(64),
      'Acme',
      'acme_prints',
      '-acme',
      'acme-',
      'acme--prints',
      'acme prints',
      'caf%C3%A9',
    ]) {
      expect(parsePublicSlugParam(bad)).toBeUndefined();
    }
  });
});
