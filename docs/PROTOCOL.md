# Remote Addon HTTP Protocol (`v1`)

Any external server implementing this 3-endpoint stateless JSON protocol can act as a `remote_addon` resolver for custom streaming platforms inside Tuner.

---

## Authentication

If `requires_user_token: true` is declared in your manifest (or if the user enters a token in Tuner's **Resolver Access Token** field), every request from Tuner includes:

```http
Authorization: Bearer <user_token>
Content-Type: application/json
Accept: application/json
User-Agent: Tuner-RemoteAddonClient/1.0
```

Redirects are disabled on all calls from Tuner (`allow_redirects = false`), and response payloads are capped at **512 KB**.

---

## Endpoints

### 1. `POST /resolve`

Validates a user-submitted channel or broadcast URL, normalizes it to a canonical identity, and returns preview metadata.

**Request**
```json
{
  "provider": "peertube",
  "url": "https://framatube.org/w/1hMTGzVnaX57qcppwzSqJh",
  "config": {}
}
```

**Response (`200 OK`)**
```json
{
  "canonical_url": "https://framatube.org/w/1hMTGzVnaX57qcppwzSqJh",
  "normalized_key": "framatube.org:1hMTGzVnaX57qcppwzSqJh",
  "title": "Broadcast Title",
  "author": "Creator Display Name",
  "avatar_url": "https://framatube.org/lazy-static/avatars/example.png",
  "thumbnail_url": "https://framatube.org/lazy-static/thumbnails/example.jpg"
}
```

---

### 2. `POST /check`

Probes whether a stored `canonical_url` currently has an active live stream.

**Request**
```json
{
  "provider": "owncast",
  "canonical_url": "https://watch.owncast.online",
  "config": {}
}
```

**Response (`200 OK`)**
```json
{
  "status": "live",
  "reason_code": "STREAMS_AVAILABLE",
  "title": "Owncast TV",
  "author": "Owncast TV",
  "category": "opensource",
  "thumbnail_url": "https://watch.owncast.online/thumbnail.jpg",
  "avatar_url": "https://watch.owncast.online/logo"
}
```

Valid `status` values: `"live"` or `"offline"`. Always return `200` with `"status": "offline"` when a valid channel is simply not streaming.

---

### 3. `POST /streams`

Returns one or more direct playable media streams (`.m3u8`, `.mpd`, or `.mp4`).

**Request**
```json
{
  "provider": "owncast",
  "canonical_url": "https://watch.owncast.online",
  "config": {}
}
```

**Response (`200 OK`)**
```json
{
  "streams": [
    {
      "id": "hls-master",
      "label": "Auto (HLS)",
      "url": "https://watch.owncast.online/hls/stream.m3u8",
      "protocol": "hls",
      "codec": "h264"
    },
    {
      "id": "hls-0",
      "label": "720p · 4.5 Mbps (HLS)",
      "url": "https://watch.owncast.online/hls/1/stream.m3u8",
      "protocol": "hls",
      "codec": "h264",
      "resolution": "1280x720",
      "bandwidth_bps": 4540800,
      "headers": {}
    }
  ]
}
```

At most 20 variants are retained per playback request; put your adaptive master URL first if available.

---

## Error Responses

Return an HTTP `4xx` or `5xx` status with JSON matching:

```json
{
  "error": {
    "code": "CHANNEL_OFFLINE",
    "message": "No playable stream is currently active.",
    "recoverable": true
  }
}
```

Recommended error codes (automatically mapped to Tuner error envelopes):
- `INVALID_URL` (`422`) — Unsupported URL format or disallowed host.
- `PROVIDER_NOT_FOUND` (`404`) — Unknown `provider` slug.
- `CHANNEL_OFFLINE` (`404` on `/streams`, or HTTP `200` with `"status": "offline"` on `/check`).
- `AUTH_OR_ACCESS_REQUIRED` (`401` / `403`) — Missing or invalid user Bearer token / upstream paywall.
- `EXTRACTION_FAILED` (`502`) — Upstream API timeout or unexpected error.

---

## Security Requirements Enforced by Tuner

- Public manifests must **never** contain tokens or secrets.
- Returned `canonical_url`, `url`, `avatar_url`, and `thumbnail_url` values must be public `http://` or `https://` URLs without embedded `user:pass@` credentials or non-standard ports (`80`/`443` only). Loopback, RFC-1918 private, and link-local (`169.254.x.x`) targets are rejected (`422 SSRF_BLOCKED`).
- Sensitive HTTP headers (`Host`, `Cookie`, `Authorization`, `Proxy-Authorization`, `X-Service-Token`, `X-Forwarded-*`, `X-Real-IP`) are stripped from `streams[].headers`.
- Addon providers are database-isolated per user repository (`addon_{repo_id}_{slug}`) so third-party repositories can never mutate or hijack built-in providers.
