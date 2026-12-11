import { describe, expect, it } from 'vitest';

import { DEV_ROUTE_ENVIRONMENT, isDeveloperRouteEnabled } from './dev-routes';

describe('isDeveloperRouteEnabled', () => {
  it('is enabled only for the local environment', () => {
    expect(DEV_ROUTE_ENVIRONMENT).toBe('local');
    expect(isDeveloperRouteEnabled({ publicAppEnv: 'local' })).toBe(true);
    expect(isDeveloperRouteEnabled({ publicAppEnv: 'local', serverAppEnv: 'local' })).toBe(true);
    expect(isDeveloperRouteEnabled({ publicAppEnv: 'local', serverAppEnv: '' })).toBe(true);
  });

  it('is disabled for sandbox, production, unknown or missing public env', () => {
    for (const env of ['sandbox', 'production', 'staging', 'LOCAL', '', undefined]) {
      expect(isDeveloperRouteEnabled({ publicAppEnv: env })).toBe(false);
    }
  });

  it('a non-local server APP_ENV wins over a local public build', () => {
    expect(isDeveloperRouteEnabled({ publicAppEnv: 'local', serverAppEnv: 'production' })).toBe(
      false,
    );
    expect(isDeveloperRouteEnabled({ publicAppEnv: 'local', serverAppEnv: 'sandbox' })).toBe(false);
    expect(isDeveloperRouteEnabled({ publicAppEnv: 'production', serverAppEnv: 'local' })).toBe(
      false,
    );
  });
});
