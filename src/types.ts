/**
 * @fileoverview Core TypeScript contracts for the Tuner Remote Addon v1 protocol.
 *
 * How Tuner communicates with a Remote Addon:
 * 1. User imports a repository manifest JSON (for example `extensions/peertube-live.json`)
 *    containing `"resolver": { "type": "remote_addon", "endpoint_base_url": "..." }`.
 * 2. When the user adds or previews a channel URL, Tuner sends `POST /resolve` so your addon
 *    validates the URL, canonicalizes it, and returns preview metadata.
 * 3. Background polling & manual refreshes send `POST /check` to determine `"live"` vs `"offline"`.
 * 4. Pressing Play sends `POST /streams` so your addon returns direct playable media URLs
 *    (`.m3u8`, `.mpd`, or `.mp4`). Tuner picks a variant and streams directly from CDN/source.
 *
 * Every endpoint is completely stateless — no database or session state is required in your addon.
 */

/**
 * Payload sent by Tuner to `POST /resolve` when validating or adding a channel URL.
 */
export interface ResolveRequest {
  /** Lowercase provider slug matching `providers[].slug` in your manifest (e.g. `"peertube"`). */
  provider: string;
  /** Raw HTTPS URL pasted by the user (guaranteed to match `providers[].domains`). */
  url: string;
  /**
   * Optional per-user provider configuration values defined by `config_schema` in your manifest.
   * Empty object `{}` when the provider does not require custom settings or API keys.
   */
  config?: Record<string, unknown>;
}

/**
 * Response expected from `POST /resolve` (`200 OK`).
 */
export interface ResolveResponse {
  /** Normalized HTTPS URL stored as the channel's canonical identity and passed to `/check` & `/streams`. */
  canonical_url: string;
  /**
   * Stable unique key within this provider for deduplication across URL variants
   * (e.g. `https://framatube.org/w/abc` and `https://framatube.org/videos/watch/abc`
   * should both emit the same `normalized_key` such as `"framatube.org:abc"`).
   */
  normalized_key: string;
  /** Optional channel or broadcast title shown in the preview card. */
  title?: string | null;
  /** Optional creator / channel display name. */
  author?: string | null;
  /** Optional public HTTP/HTTPS avatar URL (SSRF-validated by Tuner). */
  avatar_url?: string | null;
  /** Optional public HTTP/HTTPS thumbnail/poster URL (SSRF-validated by Tuner). */
  thumbnail_url?: string | null;
}

/**
 * Payload sent by Tuner to `POST /check` to probe live broadcast status.
 */
export interface CheckRequest {
  /** Provider slug from your manifest. */
  provider: string;
  /** The `canonical_url` previously returned by `POST /resolve`. */
  canonical_url: string;
  /** Optional per-user provider configuration values from `config_schema`. */
  config?: Record<string, unknown>;
}

/**
 * Response expected from `POST /check` (`200 OK`).
 */
export interface CheckResponse {
  /** Broadcast availability state. Return `"offline"` instead of HTTP 404 when a channel exists but is not streaming. */
  status: 'live' | 'offline';
  /**
   * Machine-readable diagnostic reason code shown in logs/diagnostics.
   * Common values: `"STREAMS_AVAILABLE"`, `"CHANNEL_OFFLINE"`, `"RATE_LIMITED"`, `"GEO_RESTRICTED"`.
   */
  reason_code: string;
  /** Current stream/video title, if available. */
  title?: string | null;
  /** Current creator display name, if available. */
  author?: string | null;
  /** Optional category or topic tag (e.g. `"Gaming"`, `"Science"`). */
  category?: string | null;
  /** Optional preview thumbnail URL (must be a public HTTP/HTTPS URL). */
  thumbnail_url?: string | null;
  /** Optional channel avatar URL (must be a public HTTP/HTTPS URL). */
  avatar_url?: string | null;
}

/**
 * Payload sent by Tuner to `POST /streams` when a user starts playback.
 */
export interface StreamsRequest {
  /** Provider slug from your manifest. */
  provider: string;
  /** The `canonical_url` previously returned by `POST /resolve`. */
  canonical_url: string;
  /** Optional per-user provider configuration values from `config_schema`. */
  config?: Record<string, unknown>;
}

/**
 * Single playable media variant returned inside `StreamsResponse.streams`.
 */
export interface StreamVariant {
  /** Unique variant identifier within this response (e.g. `"hls-master"`, `"hls-1080p"`). */
  id: string;
  /** Human-readable quality selector label rendered in the mobile player (e.g. `"1080p (HLS)"`). */
  label: string;
  /**
   * Direct playable manifest or media URL.
   * Security note: Tuner blocks loopback, private, and link-local IP targets via SSRF validation.
   */
  url: string;
  /** Container/streaming protocol used by the native player. */
  protocol: 'hls' | 'dash' | 'http';
  /** Video codec identifier (for example `"h264"`, `"hevc"`, `"vp9"`, `"av1"`). Defaults to `"h264"` if omitted. */
  codec?: string;
  /** Optional dimensions formatted as `"WIDTHxHEIGHT"` (e.g. `"1920x1080"`). */
  resolution?: string | null;
  /** Optional bitrate in bits per second (used for automatic variant sorting). */
  bandwidth_bps?: number | null;
  /**
   * Optional HTTP headers needed by the media CDN (for example `Referer` or `User-Agent`).
   * Security note: privileged headers such as `Cookie`, `Authorization`, `Host`, and `X-Service-Token`
   * are automatically stripped by Tuner before reaching clients.
   */
  headers?: Record<string, string>;
}

/**
 * Response expected from `POST /streams` (`200 OK`).
 */
export interface StreamsResponse {
  /** Up to 20 ordered playable variants (put adaptive master playlists first when available). */
  streams: StreamVariant[];
}

/**
 * Standardized JSON error envelope returned for `4xx`/`5xx` addon responses.
 */
export interface AddonErrorBody {
  error: {
    /** Canonical Tuner error code (e.g. `INVALID_URL`, `CHANNEL_OFFLINE`, `AUTH_OR_ACCESS_REQUIRED`, `EXTRACTION_FAILED`). */
    code: string;
    /** Safe human-readable explanation suitable for logs and UI feedback. */
    message: string;
    /** Whether retrying later or fixing user input might succeed. */
    recoverable: boolean;
  };
}

/**
 * Typed HTTP exception caught by Hono's `app.onError` handler in `src/app.ts`.
 * Throw this inside any provider handler to emit a clean `AddonErrorBody` JSON response.
 */
export class AddonHttpError extends Error {
  constructor(
    /** HTTP status code to return (`401`, `403`, `404`, `422`, `502`, etc.). */
    public readonly statusCode: number,
    /** Machine-readable Tuner error code (e.g. `INVALID_URL`, `CHANNEL_OFFLINE`). */
    public readonly code: string,
    /** Human-readable error message. */
    message: string,
    /** Whether the client should treat this error as retryable or user-recoverable. */
    public readonly recoverable = false,
  ) {
    super(message);
    this.name = 'AddonHttpError';
  }
}

/**
 * Contract that every platform integration module in `src/providers/` must implement
 * and register in `src/providers/registry.ts`.
 */
export interface ExtensionProvider {
  /**
   * Unique lowercase provider slug matching `providers[].slug` in `extensions/*.json`
   * (must match regex `/^[a-z0-9_-]{2,64}$/`).
   */
  readonly slug: string;

  /**
   * Normalize a user-submitted URL, verify it targets this platform, and fetch preview metadata.
   */
  resolve(input: ResolveRequest, envHosts?: string[]): Promise<ResolveResponse>;

  /**
   * Probe whether a canonical channel URL currently has active live/playable streams.
   */
  check(input: CheckRequest, envHosts?: string[]): Promise<CheckResponse>;

  /**
   * Extract one or more direct playable HLS/DASH/HTTP stream variants for playback.
   */
  streams(input: StreamsRequest, envHosts?: string[]): Promise<StreamsResponse>;
}
