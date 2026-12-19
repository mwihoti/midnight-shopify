import { indexerPublicDataProvider } from '@midnightntwrk/midnight-js-indexer-public-data-provider';

import type { MidnightEndpoints } from '../index.js';

export function buildPublicDataProvider(endpoints: MidnightEndpoints) {
  return indexerPublicDataProvider(endpoints.indexerUrl, endpoints.indexerWsUrl);
}
