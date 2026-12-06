/**
 * @fileoverview Second reference provider: Open-Source Owncast live streaming servers.
 *
 * Why this provider is included alongside PeerTube:
 * While `peertube.ts` demonstrates extracting pre-listed stream variants straight from a REST API,
 * many real-world platforms only expose an HLS master playlist URL (`/hls/stream.m3u8`).
 * This file demonstrates how to:
 * 1. Fetch server identity & live status concurrently (`Promise.all` on `/api/config` + `/api/status`).
 * 2. Parse an HLS `#EXT-X-STREAM-INF` master playlist into individual quality `StreamVariant`s
 *    with accurate resolution, bandwidth (`BANDWIDTH`), and codec hints (`CODECS`).
 * 3. Enforce an explicit instance host allowlist (`DEFAULT_ALLOWED_HOSTS` / `OWNCAST_ALLOWED_HOSTS`).
 *
 * Official Owncast client API endpoints used:
 * - `GET /api/config`       -> Server name, logo, summary, tags
 * - `GET /api/status`       -> Live boolean (`online`), `streamTitle`, viewer metrics
 * - `GET /hls/stream.m3u8`  -> Live HLS master playlist
 */

import {
  AddonHttpError,
  type CheckRequest,
  type CheckResponse,
  type ExtensionProvider,
  type ResolveRequest,
  type ResolveResponse,
  type StreamsRequest,
  type StreamsResponse,
  type StreamVariant,
} from '../types.js';
import { assertAllowedHttpsUrl, fetchJson, fetchText, resolveAbsoluteUrl } from '../utils/http.js';

/** Subset of Owncast `GET /api/config` public response fields. */
interface OwncastConfigResponse {
  name?: string;
  summary?: string;
  logo?: string;
  tags?: string[];
}

/** Subset of Owncast `GET /api/status` public response fields. */
interface OwncastStatusResponse {
  online?: boolean;
  streamTitle?: string | null;
  lastConnectTime?: string | null;
}

/**
 * Default public Owncast server hostnames permitted when `OWNCAST_ALLOWED_HOSTS` is unset.
 * `watch.owncast.online` is Owncast's official public 24/7 showcase stream.
 */
const DEFAULT_ALLOWED_HOSTS = ['watch.owncast.online'];

/**
 * Validates and normalizes an Owncast instance URL (`https://watch.owncast.online/...`)
 * into its root origin (because Owncast represents one channel per hostname).
 */
function parseOwncastTarget(
  rawUrl: string,
  allowedHosts: string[],
): { origin: string; host: string; canonicalUrl: string } {
  const parsed = assertAllowedHttpsUrl(rawUrl, allowedHosts, 'Owncast');
  const host = parsed.hostname.toLowerCase();

  return {
    origin: parsed.origin,
    host,
    canonicalUrl: parsed.origin,
  };
}

/**
 * Fetches `/api/config` and `/api/status` concurrently so `/resolve` and `/check` stay fast.
 */
async function loadServerState(origin: string): Promise<{
  config: OwncastConfigResponse;
  status: OwncastStatusResponse;
}> {
  const [config, status] = await Promise.all([
    fetchJson<OwncastConfigResponse>(`${origin}/api/config`, 'Owncast'),
    fetchJson<OwncastStatusResponse>(`${origin}/api/status`, 'Owncast'),
  ]);

  return { config, status };
}

/**
 * Infers short video codec name (`h264`, `hevc`, `av1`) from an HLS `CODECS="..."` attribute.
 */
function normalizeHlsCodec(codecsAttr?: string): string {
  const value = (codecsAttr ?? '').toLowerCase();
  if (value.includes('hev1') || value.includes('hvc1')) return 'hevc';
  if (value.includes('av01')) return 'av1';
  if (value.includes('vp09') || value.includes('vp9')) return 'vp9';
  return 'h264';
}

/**
 * Parses an HLS master playlist (`#EXT-X-STREAM-INF`) into sorted concrete `StreamVariant[]`,
 * always keeping `"Auto (HLS)"` (`masterUrl`) first for adaptive ABR switching.
 *
 * Example playlist lines handled:
 * ```m3u8
 * #EXT-X-STREAM-INF:BANDWIDTH=4540800,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2"
 * 1/stream.m3u8
 * ```
 */
export function parseHlsMasterPlaylist(playlistText: string, masterUrl: string): StreamVariant[] {
  const variants: StreamVariant[] = [
    {
      id: 'hls-master',
      label: 'Auto (HLS)',
      url: masterUrl,
      protocol: 'hls',
      codec: 'h264',
    },
  ];

  const lines = playlistText.split(/\r?\n/).map((line) => line.trim());
  const parsedQualities: StreamVariant[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;

    // Look ahead for the next non-empty, non-comment URI line referencing this variant playlist.
    let uriLine = '';
    for (let j = i + 1; j < lines.length; j += 1) {
      if (lines[j] && !lines[j].startsWith('#')) {
        uriLine = lines[j];
        break;
      }
    }
    if (!uriLine) continue;

    const attrs = line.slice('#EXT-X-STREAM-INF:'.length);
    const bandwidthMatch = attrs.match(/BANDWIDTH=(\d+)/i);
    const resolutionMatch = attrs.match(/RESOLUTION=(\d+x\d+)/i);
    const codecsMatch = attrs.match(/CODECS="([^"]+)"/i);

    const bandwidthBps = bandwidthMatch ? Number(bandwidthMatch[1]) : null;
    const resolution = resolutionMatch ? resolutionMatch[1] : null;
    const codec = normalizeHlsCodec(codecsMatch?.[1]);

    // Build readable label such as "720p (4.5 Mbps HLS)" so multi-bitrate streams with identical heights stand out.
    const heightPart = resolution ? `${resolution.split('x')[1]}p` : 'Stream';
    const bitratePart = bandwidthBps ? `${(bandwidthBps / 1_000_000).toFixed(1)} Mbps` : null;
    const label = bitratePart ? `${heightPart} · ${bitratePart} (HLS)` : `${heightPart} (HLS)`;

    parsedQualities.push({
      id: `hls-${parsedQualities.length}`,
      label,
      url: new URL(uriLine, masterUrl).toString(),
      protocol: 'hls',
      codec,
      resolution,
      bandwidth_bps: bandwidthBps,
    });
  }

  // Sort explicit qualities highest-bitrate-first behind the adaptive master entry.
  parsedQualities.sort((a, b) => (b.bandwidth_bps ?? 0) - (a.bandwidth_bps ?? 0));
  return [...variants, ...parsedQualities];
}

/**
 * Exported Owncast `ExtensionProvider` instance registered in `src/providers/registry.ts`.
 */
export const owncastProvider: ExtensionProvider = {
  slug: 'owncast',

  /**
   * Resolves an Owncast instance URL and fetches its server name, stream title, and logo artwork.
   */
  async resolve(input: ResolveRequest, envHosts?: string[]): Promise<ResolveResponse> {
    const hosts = envHosts && envHosts.length > 0 ? envHosts : DEFAULT_ALLOWED_HOSTS;
    const target = parseOwncastTarget(input.url, hosts);
    const { config, status } = await loadServerState(target.origin);

    const serverName = config.name?.trim() || target.host;
    const streamTitle = status.streamTitle?.trim() || serverName;
    const avatarUrl = resolveAbsoluteUrl(target.origin, config.logo);

    return {
      canonical_url: target.canonicalUrl,
      normalized_key: target.host,
      title: streamTitle,
      author: serverName,
      avatar_url: avatarUrl,
      thumbnail_url: status.online ? `${target.origin}/thumbnail.jpg` : avatarUrl,
    };
  },

  /**
   * Probes live status directly from Owncast `/api/status` (`online === true`).
   */
  async check(input: CheckRequest, envHosts?: string[]): Promise<CheckResponse> {
    const hosts = envHosts && envHosts.length > 0 ? envHosts : DEFAULT_ALLOWED_HOSTS;
    const target = parseOwncastTarget(input.canonical_url, hosts);
    const { config, status } = await loadServerState(target.origin);

    const isLive = status.online === true;
    const serverName = config.name?.trim() || target.host;
    const streamTitle = status.streamTitle?.trim() || serverName;
    const avatarUrl = resolveAbsoluteUrl(target.origin, config.logo);

    return {
      status: isLive ? 'live' : 'offline',
      reason_code: isLive ? 'STREAMS_AVAILABLE' : 'CHANNEL_OFFLINE',
      title: streamTitle,
      author: serverName,
      category: config.tags?.[0] ?? 'Live Stream',
      thumbnail_url: isLive ? `${target.origin}/thumbnail.jpg` : avatarUrl,
      avatar_url: avatarUrl,
    };
  },

  /**
   * Verifies the Owncast server is currently broadcasting, then fetches and parses
   * `${origin}/hls/stream.m3u8` into adaptive + per-bitrate HLS variants.
   */
  async streams(input: StreamsRequest, envHosts?: string[]): Promise<StreamsResponse> {
    const hosts = envHosts && envHosts.length > 0 ? envHosts : DEFAULT_ALLOWED_HOSTS;
    const target = parseOwncastTarget(input.canonical_url, hosts);
    const status = await fetchJson<OwncastStatusResponse>(`${target.origin}/api/status`, 'Owncast');

    if (status.online !== true) {
      throw new AddonHttpError(404, 'CHANNEL_OFFLINE', 'Owncast server is currently offline.', true);
    }

    const masterUrl = `${target.origin}/hls/stream.m3u8`;
    try {
      const playlistText = await fetchText(masterUrl, 'Owncast HLS');
      return { streams: parseHlsMasterPlaylist(playlistText, masterUrl) };
    } catch {
      // If upstream temporarily refuses playlist inspection, still offer the direct master HLS URL.
      return {
        streams: [
          {
            id: 'hls-master',
            label: 'Auto (HLS)',
            url: masterUrl,
            protocol: 'hls',
            codec: 'h264',
          },
        ],
      };
    }
  },
};
