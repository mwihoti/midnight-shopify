/**
 * Gate for developer-only routes (`/dev/*`), e.g. the "Pay with Hushh" island preview.
 *
 * Both the public build-time environment (`NEXT_PUBLIC_APP_ENV`, inlined by Next) and, when present, the
 * server-only `APP_ENV` must say `local`. A sandbox or production deployment therefore answers 404 even
 * if someone ships a build made with a local public env. Pure function; the page calls `notFound()`.
 */
export interface DevRouteEnv {
  /** `getPublicEnv().NEXT_PUBLIC_APP_ENV` */
  readonly publicAppEnv: string | undefined;
  /** `process.env.APP_ENV` read server-side (undefined when the server does not set it). */
  readonly serverAppEnv?: string | undefined;
}

export const DEV_ROUTE_ENVIRONMENT = 'local';

export function isDeveloperRouteEnabled(env: DevRouteEnv): boolean {
  if (env.publicAppEnv !== DEV_ROUTE_ENVIRONMENT) return false;
  const server = env.serverAppEnv?.trim();
  return server === undefined || server === '' || server === DEV_ROUTE_ENVIRONMENT;
}
