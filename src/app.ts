/**
 * @fileoverview Hono HTTP router implementing the Tuner Remote Addon v1 protocol.
 *
 * Exposed routes:
 * - `GET  /health`            — Service liveness probe & list of registered provider slugs
 * - `GET  /extensions/:file`  — Local/Docker JSON manifest server (`extensions/*.json`)
 * - `POST /resolve`           — Validate & normalize a user channel/video URL
 * - `POST /check`             — Probe current `"live"` / `"offline"` status & metadata
 * - `POST /streams`           — Return direct playable HLS/DASH/HTTP stream variants
 *
 * Notice this router stays 100% runtime-agnostic (Node.js, Docker, and Cloudflare Workers)
 * by accepting runtime config via `AddonRuntimeConfig` instead of reading `process.env` directly.
 */

import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { getProvider, listProviderSlugs } from './providers/registry.js';
import { AddonHttpError, type ExtensionProvider } from './types.js';

/**
 * Runtime configuration injected by the server entrypoint (`server.ts`, `worker.ts`, or tests).
 */
export interface AddonRuntimeConfig {
  /**
   * Optional Bearer secret expected in `Authorization: Bearer <token>` on `/resolve`,
   * `/check`, and `/streams`. Leave empty/undefined for open public addons.
   */
  accessToken?: string;
  /**
   * Fallback hostname allowlist forwarded to any provider that does not have an entry in
   * `providerAllowedHosts`. Useful in unit tests or single-allowlist deployments.
   */
  allowedHosts?: string[];
  /**
   * Per-provider hostname allowlists keyed by lowercase provider slug
   * (for example `{ peertube: ['framatube.org'], owncast: ['watch.owncast.online'] }`).
   */
  providerAllowedHosts?: Record<string, string[]>;
  /**
   * Optional manifest reader used by `GET /extensions/:file` (enabled in Node/Docker mode).
   */
  loadManifest?: (filename: string) => Promise<string | null>;
}

/**
 * Constant-time UTF-8 string comparison safe across Node.js and edge WebCrypto/Workers runtimes.
 */
function tokensEqual(provided: string, expected: string): boolean {
  const encoder = new TextEncoder();
  const a = encoder.encode(provided);
  const b = encoder.encode(expected);
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i += 1) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

/** Type guard verifying that an unknown value is a non-null plain JSON object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Parses a JSON body and resolves `{ provider, targetUrl, handler, userConfig, hosts }`
 * uniformly across `/resolve`, `/check`, and `/streams`.
 */
async function parseProviderRequest(
  rawJsonPromise: Promise<unknown>,
  urlField: 'url' | 'canonical_url',
  config: AddonRuntimeConfig,
): Promise<{
  providerSlug: string;
  targetUrl: string;
  handler: ExtensionProvider;
  userConfig?: Record<string, unknown>;
  hosts?: string[];
}> {
  const raw = await rawJsonPromise.catch(() => null);
  const body = isRecord(raw) ? raw : null;
  const providerSlug = typeof body?.provider === 'string' ? body.provider.trim().toLowerCase() : '';
  const targetUrl = typeof body?.[urlField] === 'string' ? body[urlField] : '';

  if (!providerSlug || !targetUrl) {
    throw new AddonHttpError(422, 'INVALID_URL', `Both provider and ${urlField} are required.`, true);
  }

  const handler = getProvider(providerSlug);
  if (!handler) {
    throw new AddonHttpError(404, 'PROVIDER_NOT_FOUND', `Unsupported provider '${providerSlug}'.`, false);
  }

  const perProviderHosts = config.providerAllowedHosts?.[handler.slug];
  const hosts = perProviderHosts && perProviderHosts.length > 0 ? perProviderHosts : config.allowedHosts;

  return {
    providerSlug: handler.slug,
    targetUrl,
    handler,
    userConfig: isRecord(body?.config) ? body.config : undefined,
    hosts,
  };
}

/**
 * Creates a configured Hono application ready for Node (`@hono/node-server`),
 * Cloudflare Workers (`export default { fetch }`), or direct unit tests (`app.request(...)`).
 */
export function createAddonApp(config: AddonRuntimeConfig = {}): Hono {
  const app = new Hono();
  app.use('*', cors());

  // Normalize all thrown errors into Tuner's standard `{ error: { code, message, recoverable } }` envelope.
  app.onError((err, c) => {
    if (err instanceof AddonHttpError) {
      return c.json(
        {
          error: {
            code: err.code,
            message: err.message,
            recoverable: err.recoverable,
          },
        },
        err.statusCode as 400 | 401 | 403 | 404 | 422 | 502,
      );
    }

    return c.json(
      {
        error: {
          code: 'EXTRACTION_FAILED',
          message: 'Unexpected addon error while processing request.',
          recoverable: true,
        },
      },
      500,
    );
  });

  /** Health & provider discovery endpoint showing every registered provider slug. */
  app.get('/health', (c) =>
    c.json({
      status: 'ok',
      providers: listProviderSlugs(),
    }),
  );

  /**
   * Convenience endpoint serving JSON extension manifests from `extensions/*.json` during local
   * Node/Docker testing. Strictly validates the filename to block path traversal (`../`).
   */
  app.get('/extensions/:file', async (c) => {
    const file = c.req.param('file');
    if (!/^[a-z0-9_-]+\.json$/i.test(file) || !config.loadManifest) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'Manifest not found.', recoverable: false } }, 404);
    }
    const content = await config.loadManifest(file);
    if (!content) {
      return c.json({ error: { code: 'NOT_FOUND', message: 'Manifest not found.', recoverable: false } }, 404);
    }
    return c.body(content, 200, { 'Content-Type': 'application/json; charset=utf-8' });
  });

  /** Middleware enforcing `Authorization: Bearer <token>` whenever `ADDON_ACCESS_TOKEN` is configured. */
  const requireAuth = async (c: Parameters<Parameters<typeof app.use>[1]>[0], next: () => Promise<void>) => {
    const expected = config.accessToken?.trim();
    if (expected) {
      const header = c.req.header('authorization') ?? '';
      const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
      if (!token || !tokensEqual(token, expected)) {
        throw new AddonHttpError(401, 'AUTH_OR_ACCESS_REQUIRED', 'Missing or invalid addon Bearer token.', false);
      }
    }
    await next();
  };

  /** Step 1: validate a user-submitted channel URL and return canonical identity + preview metadata. */
  app.post('/resolve', requireAuth, async (c) => {
    const req = await parseProviderRequest(c.req.json(), 'url', config);
    const result = await req.handler.resolve(
      req.userConfig
        ? { provider: req.providerSlug, url: req.targetUrl, config: req.userConfig }
        : { provider: req.providerSlug, url: req.targetUrl },
      req.hosts,
    );
    return c.json(result);
  });

  /** Step 2: probe whether a followed `canonical_url` currently has live streams available. */
  app.post('/check', requireAuth, async (c) => {
    const req = await parseProviderRequest(c.req.json(), 'canonical_url', config);
    const result = await req.handler.check(
      req.userConfig
        ? { provider: req.providerSlug, canonical_url: req.targetUrl, config: req.userConfig }
        : { provider: req.providerSlug, canonical_url: req.targetUrl },
      req.hosts,
    );
    return c.json(result);
  });

  /** Step 3: extract direct playable HLS/DASH/HTTP media stream variants for playback. */
  app.post('/streams', requireAuth, async (c) => {
    const req = await parseProviderRequest(c.req.json(), 'canonical_url', config);
    const result = await req.handler.streams(
      req.userConfig
        ? { provider: req.providerSlug, canonical_url: req.targetUrl, config: req.userConfig }
        : { provider: req.providerSlug, canonical_url: req.targetUrl },
      req.hosts,
    );
    return c.json(result);
  });

  return app;
}
