/**
 * @fileoverview Cloudflare Workers entrypoint for serverless Remote Addon deployments.
 *
 * Configure secrets & runtime vars in Cloudflare Dashboard or Wrangler CLI:
 * - `npx wrangler secret put ADDON_ACCESS_TOKEN`
 * - `wrangler.toml` `[vars]` for `PEERTUBE_ALLOWED_HOSTS` / `OWNCAST_ALLOWED_HOSTS`
 *
 * Note: Cloudflare Workers have no local filesystem, so publish `extensions/*.json`
 * on public GitHub (`raw.githubusercontent.com`) or Cloudflare R2/Assets.
 */

import { createAddonApp } from './app.js';
import { parseHostList } from './utils/http.js';

/** Cloudflare Workers environment bindings injected per request. */
interface WorkerEnv {
  /** Optional Bearer token set via `wrangler secret put ADDON_ACCESS_TOKEN`. */
  ADDON_ACCESS_TOKEN?: string;
  /** Optional comma-separated PeerTube instance hostnames. */
  PEERTUBE_ALLOWED_HOSTS?: string;
  /** Optional comma-separated Owncast server hostnames. */
  OWNCAST_ALLOWED_HOSTS?: string;
}

export default {
  /**
   * Standard Cloudflare Workers `fetch` handler delegating directly to Hono.
   */
  fetch(request: Request, env: WorkerEnv): Response | Promise<Response> {
    const app = createAddonApp({
      accessToken: env.ADDON_ACCESS_TOKEN,
      providerAllowedHosts: {
        peertube: parseHostList(env.PEERTUBE_ALLOWED_HOSTS),
        owncast: parseHostList(env.OWNCAST_ALLOWED_HOSTS),
      },
    });

    return app.fetch(request);
  },
};
