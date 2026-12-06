/**
 * @fileoverview Reference provider #1: Federated PeerTube instances via official REST API.
 *
 * Study this file alongside `src/providers/owncast.ts`:
 * - `peertube.ts` demonstrates extracting pre-enumerated HLS/MP4 URLs directly from a JSON API
 *   (`/api/v1/videos/:id` and `/api/v1/video-channels/:name/videos`).
 * - `owncast.ts` demonstrates probing live server status and parsing an `.m3u8` master playlist.
 *
 * Reference API docs: https://docs.joinpeertube.org/api-rest-reference.html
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
import { assertAllowedHttpsUrl, fetchJson, resolveAbsoluteUrl } from '../utils/http.js';

/** Upstream PeerTube avatar entry returned inside `channel.avatars` / `account.avatars`. */
interface PeerTubeAvatar {
  fileUrl?: string;
  path?: string;
  width?: number;
}

/** Upstream PeerTube thumbnail entry returned inside `thumbnails`. */
interface PeerTubeThumbnail {
  fileUrl?: string;
  width?: number;
}

/** Single quality file (per-resolution HLS playlist or MP4 fallback) returned by PeerTube API. */
interface PeerTubeStreamingFile {
  playlistUrl?: string;
  fileUrl?: string;
  width?: number;
  height?: number;
  resolution?: { id?: number; label?: string };
}

/** Streaming playlist container returned on PeerTube videos/livestreams (`type: 1` = HLS). */
interface PeerTubeStreamingPlaylist {
  type?: number;
  playlistUrl?: string;
  files?: PeerTubeStreamingFile[];
}

/** Subset of PeerTube `/api/v1/videos/{id}` JSON fields consumed by this provider. */
interface PeerTubeVideoResponse {
  uuid?: string;
  shortUUID?: string;
  name?: string;
  url?: string;
  isLive?: boolean;
  state?: { id?: number; label?: string };
  category?: { label?: string | null };
  thumbnailPath?: string;
  thumbnails?: PeerTubeThumbnail[];
  channel?: {
    displayName?: string;
    name?: string;
    avatars?: PeerTubeAvatar[];
  };
  account?: {
    displayName?: string;
    avatars?: PeerTubeAvatar[];
  };
  streamingPlaylists?: PeerTubeStreamingPlaylist[];
  files?: PeerTubeStreamingFile[];
}

/** Subset of PeerTube `/api/v1/video-channels/{name}/videos` response. */
interface PeerTubeChannelVideosResponse {
  data?: PeerTubeVideoResponse[];
}

/**
 * Default federated PeerTube instances permitted when `PEERTUBE_ALLOWED_HOSTS` is unset.
 */
const DEFAULT_ALLOWED_HOSTS = [
  'framatube.org',
  'peertube.tv',
  'tube.tchncs.de',
  'tilvids.com',
];

/** Picks a crisp avatar image (`width >= 120px` preferred) from channel or account metadata. */
function pickAvatar(origin: string, video: PeerTubeVideoResponse): string | null {
  const avatars = video.channel?.avatars ?? video.account?.avatars ?? [];
  const best = avatars.find((a) => (a.width ?? 0) >= 120) ?? avatars[0];
  return resolveAbsoluteUrl(origin, best?.fileUrl ?? best?.path ?? null);
}

/** Picks a medium-to-high-resolution poster thumbnail (`width >= 480px` preferred). */
function pickThumbnail(origin: string, video: PeerTubeVideoResponse): string | null {
  const thumbs = video.thumbnails ?? [];
  const best = thumbs.find((t) => (t.width ?? 0) >= 480) ?? thumbs[0];
  return resolveAbsoluteUrl(origin, best?.fileUrl ?? video.thumbnailPath ?? null);
}

/**
 * Parses and security-validates a PeerTube video or channel URL into a canonical target.
 *
 * Supported input paths:
 * - Video / Livestream URLs: `/w/<id>`, `/videos/watch/<id>`, `/videos/embed/<id>`
 * - Channel URLs: `/c/<handle>` or `/video-channels/<handle>`
 *
 * @throws {AddonHttpError} `422 INVALID_URL` when malformed, non-HTTPS, unlisted host, or unsupported path.
 */
function parsePeerTubeTarget(
  rawUrl: string,
  allowedHosts: string[],
): { origin: string; host: string; kind: 'video' | 'channel'; id: string; canonicalUrl: string } {
  const parsed = assertAllowedHttpsUrl(rawUrl, allowedHosts, 'PeerTube');
  const host = parsed.hostname.toLowerCase();

  const videoMatch = parsed.pathname.match(/^\/(?:w|videos\/watch|videos\/embed)\/([A-Za-z0-9_-]+)/);
  if (videoMatch) {
    const id = videoMatch[1];
    return {
      origin: parsed.origin,
      host,
      kind: 'video',
      id,
      canonicalUrl: `${parsed.origin}/w/${id}`,
    };
  }

  const channelMatch = parsed.pathname.match(/^\/(?:c|video-channels)\/([^/?#]+)/);
  if (channelMatch) {
    const channelName = channelMatch[1];
    return {
      origin: parsed.origin,
      host,
      kind: 'channel',
      id: channelName,
      canonicalUrl: `${parsed.origin}/c/${channelName}/videos`,
    };
  }

  throw new AddonHttpError(
    422,
    'INVALID_URL',
    'Expected a PeerTube watch (/w/<id>) or channel (/c/<name>/videos) URL.',
    true,
  );
}

/**
 * Resolves a PeerTube video or channel target and fetches the full video detail payload.
 * For channel URLs (`/c/<name>`), queries live streams first (`isLive=true`), then falls back
 * to the latest video so preview metadata still renders cleanly when offline.
 */
async function loadTargetVideo(
  rawUrl: string,
  allowedHosts: string[],
): Promise<{
  origin: string;
  host: string;
  canonicalUrl: string;
  normalizedKey: string;
  video: PeerTubeVideoResponse | null;
}> {
  const target = parsePeerTubeTarget(rawUrl, allowedHosts);
  if (target.kind === 'video') {
    const video = await fetchJson<PeerTubeVideoResponse>(
      `${target.origin}/api/v1/videos/${encodeURIComponent(target.id)}`,
      'PeerTube',
    );
    const idForKey = video.shortUUID ?? video.uuid ?? target.id;
    return {
      origin: target.origin,
      host: target.host,
      canonicalUrl: target.canonicalUrl,
      normalizedKey: `${target.host}:${idForKey}`,
      video,
    };
  }

  const liveList = await fetchJson<PeerTubeChannelVideosResponse>(
    `${target.origin}/api/v1/video-channels/${encodeURIComponent(target.id)}/videos?isLive=true&count=1`,
    'PeerTube',
  );
  let videoSummary = liveList.data?.[0];
  if (!videoSummary) {
    const latestList = await fetchJson<PeerTubeChannelVideosResponse>(
      `${target.origin}/api/v1/video-channels/${encodeURIComponent(target.id)}/videos?count=1&sort=-publishedAt`,
      'PeerTube',
    );
    videoSummary = latestList.data?.[0];
  }

  if (!videoSummary?.uuid) {
    return {
      origin: target.origin,
      host: target.host,
      canonicalUrl: target.canonicalUrl,
      normalizedKey: `${target.host}:channel:${target.id}`,
      video: null,
    };
  }

  // Channel list responses omit `streamingPlaylists`; fetch full video details to inspect streams.
  const fullVideo = await fetchJson<PeerTubeVideoResponse>(
    `${target.origin}/api/v1/videos/${encodeURIComponent(videoSummary.uuid)}`,
    'PeerTube',
  );
  return {
    origin: target.origin,
    host: target.host,
    canonicalUrl: target.canonicalUrl,
    normalizedKey: `${target.host}:channel:${target.id}`,
    video: fullVideo,
  };
}

/**
 * Extracts HLS variants first (adaptive master + per-resolution playlists), falling back
 * to progressive HTTP MP4 files if HLS is disabled on the PeerTube instance.
 */
function extractPlayableVariants(video: PeerTubeVideoResponse | null): StreamVariant[] {
  if (!video) return [];
  const variants: StreamVariant[] = [];

  for (const pl of video.streamingPlaylists ?? []) {
    if (pl.playlistUrl) {
      variants.push({
        id: 'hls-master',
        label: 'Auto (HLS)',
        url: pl.playlistUrl,
        protocol: 'hls',
        codec: 'h264',
      });
    }
    for (const file of pl.files ?? []) {
      if (!file.playlistUrl) continue;
      const resLabel = file.resolution?.label ?? (file.height ? `${file.height}p` : 'Variant');
      variants.push({
        id: `hls-${resLabel}`,
        label: `${resLabel} (HLS)`,
        url: file.playlistUrl,
        protocol: 'hls',
        codec: 'h264',
        resolution: file.width && file.height ? `${file.width}x${file.height}` : null,
      });
    }
  }

  if (variants.length === 0) {
    for (const file of video.files ?? []) {
      if (!file.fileUrl) continue;
      const resLabel = file.resolution?.label ?? (file.height ? `${file.height}p` : 'MP4');
      variants.push({
        id: `mp4-${resLabel}`,
        label: `${resLabel} (HTTP)`,
        url: file.fileUrl,
        protocol: 'http',
        codec: 'h264',
        resolution: file.width && file.height ? `${file.width}x${file.height}` : null,
      });
    }
  }

  return variants;
}

/**
 * Exported PeerTube `ExtensionProvider` instance consumed by `src/providers/registry.ts`.
 */
export const peertubeProvider: ExtensionProvider = {
  slug: 'peertube',

  /** Resolves a PeerTube watch or channel link and returns canonical identity + preview metadata. */
  async resolve(input: ResolveRequest, envHosts?: string[]): Promise<ResolveResponse> {
    const hosts = envHosts && envHosts.length > 0 ? envHosts : DEFAULT_ALLOWED_HOSTS;
    const loaded = await loadTargetVideo(input.url, hosts);

    return {
      canonical_url: loaded.canonicalUrl,
      normalized_key: loaded.normalizedKey,
      title: loaded.video?.name ?? null,
      author: loaded.video?.channel?.displayName ?? loaded.video?.account?.displayName ?? null,
      avatar_url: loaded.video ? pickAvatar(loaded.origin, loaded.video) : null,
      thumbnail_url: loaded.video ? pickThumbnail(loaded.origin, loaded.video) : null,
    };
  },

  /** Probes live/playable availability. Channel URLs require `isLive === true` to report `"live"`. */
  async check(input: CheckRequest, envHosts?: string[]): Promise<CheckResponse> {
    const hosts = envHosts && envHosts.length > 0 ? envHosts : DEFAULT_ALLOWED_HOSTS;
    const loaded = await loadTargetVideo(input.canonical_url, hosts);
    const variants = extractPlayableVariants(loaded.video);
    const isChannel = parsePeerTubeTarget(input.canonical_url, hosts).kind === 'channel';

    const hasStream = variants.length > 0 && (!isChannel || loaded.video?.isLive === true);

    return {
      status: hasStream ? 'live' : 'offline',
      reason_code: hasStream ? 'STREAMS_AVAILABLE' : 'CHANNEL_OFFLINE',
      title: loaded.video?.name ?? null,
      author: loaded.video?.channel?.displayName ?? loaded.video?.account?.displayName ?? null,
      category: loaded.video?.category?.label ?? null,
      thumbnail_url: loaded.video ? pickThumbnail(loaded.origin, loaded.video) : null,
      avatar_url: loaded.video ? pickAvatar(loaded.origin, loaded.video) : null,
    };
  },

  /** Returns direct playable HLS/HTTP stream variants, or throws `404 CHANNEL_OFFLINE`. */
  async streams(input: StreamsRequest, envHosts?: string[]): Promise<StreamsResponse> {
    const hosts = envHosts && envHosts.length > 0 ? envHosts : DEFAULT_ALLOWED_HOSTS;
    const loaded = await loadTargetVideo(input.canonical_url, hosts);
    const variants = extractPlayableVariants(loaded.video);

    if (variants.length === 0) {
      throw new AddonHttpError(404, 'CHANNEL_OFFLINE', 'No playable streams found on PeerTube.', true);
    }

    return { streams: variants };
  },
};
