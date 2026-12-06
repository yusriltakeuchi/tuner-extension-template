/**
 * @fileoverview Shared HTTP, URL-safety, and environment parsing utilities used across providers.
 *
 * Centralizing these helpers prevents duplicated fetch/timeout boilerplate and enforces consistent
 * SSRF/allowlist rules as you add more platform providers to `src/providers/`.
 */

import { AddonHttpError } from '../types.js';

/** Default HTTP request timeout (milliseconds) to keep serverless workers & webhooks responsive. */
const DEFAULT_FETCH_TIMEOUT_MS = 8000;

/** User-Agent header sent when querying upstream public streaming APIs. */
const ADDON_USER_AGENT = 'tuner-extension-template/1.0';

/**
 * Parses a comma-separated environment string (e.g. `"host1.org, host2.org"`)
 * into a deduplicated array of lowercase hostnames.
 */
export function parseHostList(raw?: string): string[] {
  if (!raw) return [];
  return Array.from(
    new Set(
      raw
        .split(',')
        .map((host) => host.trim().toLowerCase())
        .filter(Boolean),
    ),
  );
}

/**
 * Resolves an optional upstream relative path (such as `"/logo"` or `"/lazy-static/thumb.jpg"`)
 * against the server's `origin` into a full absolute URL string.
 */
export function resolveAbsoluteUrl(origin: string, maybeRelative?: string | null): string | null {
  if (!maybeRelative) return null;
  const trimmed = maybeRelative.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    return trimmed;
  }
  return new URL(trimmed, origin).toString();
}

/**
 * Validates that a user-submitted URL uses HTTPS and belongs to an explicitly permitted host.
 *
 * Security rule: NEVER skip host allowlisting if the target URL determines which upstream server
 * your addon fetches from — doing so turns your addon into an SSRF open proxy.
 *
 * @throws {AddonHttpError} `422 INVALID_URL` when malformed, non-HTTPS, containing credentials, or unlisted host.
 */
export function assertAllowedHttpsUrl(rawUrl: string, allowedHosts: string[], platformLabel: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new AddonHttpError(422, 'INVALID_URL', `Malformed ${platformLabel} URL.`, true);
  }

  if (parsed.username || parsed.password) {
    throw new AddonHttpError(422, 'INVALID_URL', 'Embedded URL credentials are not permitted.', true);
  }

  if (parsed.protocol !== 'https:') {
    throw new AddonHttpError(422, 'INVALID_URL', `Only HTTPS ${platformLabel} URLs are supported.`, true);
  }

  const host = parsed.hostname.toLowerCase();
  if (!allowedHosts.includes(host)) {
    throw new AddonHttpError(
      422,
      'INVALID_URL',
      `Host '${host}' is not in the configured ${platformLabel} allowlist.`,
      true,
    );
  }

  return parsed;
}

/**
 * Internal fetch wrapper normalizing HTTP 404 (`CHANNEL_OFFLINE`) and upstream failures (`502 EXTRACTION_FAILED`).
 */
async function fetchCheckedResponse(url: string, acceptHeader: string, label: string): Promise<Response> {
  const res = await fetch(url, {
    headers: {
      Accept: acceptHeader,
      'User-Agent': ADDON_USER_AGENT,
    },
    signal: AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS),
  });

  if (res.status === 404) {
    throw new AddonHttpError(404, 'CHANNEL_OFFLINE', `${label} resource was not found.`, true);
  }

  if (!res.ok) {
    throw new AddonHttpError(
      502,
      'EXTRACTION_FAILED',
      `Upstream ${label} API returned HTTP ${res.status}.`,
      true,
    );
  }

  return res;
}

/**
 * Performs an HTTPS GET request and parses the JSON body with timeout & error normalization.
 */
export async function fetchJson<T>(url: string, label = 'provider'): Promise<T> {
  const res = await fetchCheckedResponse(url, 'application/json', label);
  return (await res.json()) as T;
}

/**
 * Performs an HTTPS GET request and returns raw UTF-8 text (ideal for `.m3u8` / XML / RSS responses).
 */
export async function fetchText(url: string, label = 'provider'): Promise<string> {
  const res = await fetchCheckedResponse(url, 'application/vnd.apple.mpegurl, text/plain, */*', label);
  return await res.text();
}
