# Building a New Provider (`tuner-extension-template`)

This guide walks you step-by-step through adding a **brand-new platform provider** to this template so users can import your extension repository into Tuner and stream directly from your source.

---

## Step 1: Choose an Extraction Pattern

Every provider implements the `ExtensionProvider` interface defined in [`src/types.ts`](../src/types.ts) (`slug`, `resolve`, `check`, `streams`). Depending on what API your streaming platform provides, follow one of the two included examples:

1. **Pattern A — JSON API Returns Stream URLs Directly ([`src/providers/peertube.ts`](../src/providers/peertube.ts))**
   - Ideal for platforms whose public JSON API already includes `.m3u8` / `.mpd` / `.mp4` URLs.
   - `resolve()` parses the link cleanly and deduplicates URLs via `normalized_key`.
   - `check()` inspects live flags and artwork metadata.
   - `streams()` maps JSON entries into `StreamVariant[]`.

2. **Pattern B — Live Status JSON + Master HLS Playlist ([`src/providers/owncast.ts`](../src/providers/owncast.ts))**
   - Ideal for self-hosted/open broadcasters (Owncast, Icecast/HLS CDNs, municipal/campus cams) exposing a status endpoint plus a master `.m3u8` URL.
   - `check()` polls the lightweight status JSON endpoint.
   - `streams()` fetches the `.m3u8` text via [`fetchText`](../src/utils/http.ts) and parses `#EXT-X-STREAM-INF` into bitrate/resolution variants with [`parseHlsMasterPlaylist`](../src/providers/owncast.ts).

---

## Step 2: Create `src/providers/<your-platform>.ts`

Minimal skeleton using shared utilities from [`src/utils/http.ts`](../src/utils/http.ts):

```ts
import {
  AddonHttpError,
  type CheckRequest,
  type CheckResponse,
  type ExtensionProvider,
  type ResolveRequest,
  type ResolveResponse,
  type StreamsRequest,
  type StreamsResponse,
} from '../types.js';
import { assertAllowedHttpsUrl, fetchJson } from '../utils/http.js';

const ALLOWED_HOSTS = ['api.example.tv', 'www.example.tv'];

export const exampleProvider: ExtensionProvider = {
  slug: 'exampletv',

  async resolve(input: ResolveRequest): Promise<ResolveResponse> {
    const parsed = assertAllowedHttpsUrl(input.url, ALLOWED_HOSTS, 'ExampleTV');
    const channelSlug = parsed.pathname.replace(/^\/+|\/+$/g, '');
    if (!channelSlug) {
      throw new AddonHttpError(422, 'INVALID_URL', 'Missing channel handle in URL.', true);
    }

    const meta = await fetchJson<{ title: string; live: boolean }>(
      `https://api.example.tv/channels/${encodeURIComponent(channelSlug)}`,
      'ExampleTV',
    );

    return {
      canonical_url: `https://www.example.tv/${channelSlug}`,
      normalized_key: channelSlug.toLowerCase(),
      title: meta.title,
      author: channelSlug,
      avatar_url: null,
      thumbnail_url: null,
    };
  },

  async check(input: CheckRequest): Promise<CheckResponse> {
    const parsed = assertAllowedHttpsUrl(input.canonical_url, ALLOWED_HOSTS, 'ExampleTV');
    const channelSlug = parsed.pathname.replace(/^\/+|\/+$/g, '');
    const meta = await fetchJson<{ title: string; live: boolean }>(
      `https://api.example.tv/channels/${encodeURIComponent(channelSlug)}`,
      'ExampleTV',
    );

    return {
      status: meta.live ? 'live' : 'offline',
      reason_code: meta.live ? 'STREAMS_AVAILABLE' : 'CHANNEL_OFFLINE',
      title: meta.title,
      author: channelSlug,
    };
  },

  async streams(input: StreamsRequest): Promise<StreamsResponse> {
    const parsed = assertAllowedHttpsUrl(input.canonical_url, ALLOWED_HOSTS, 'ExampleTV');
    const channelSlug = parsed.pathname.replace(/^\/+|\/+$/g, '');
    const data = await fetchJson<{ hls_url?: string }>(
      `https://api.example.tv/channels/${encodeURIComponent(channelSlug)}/streams`,
      'ExampleTV',
    );

    if (!data.hls_url) {
      throw new AddonHttpError(404, 'CHANNEL_OFFLINE', 'Stream is offline.', true);
    }

    return {
      streams: [
        {
          id: 'hls-master',
          label: 'Auto (HLS)',
          url: data.hls_url,
          protocol: 'hls',
          codec: 'h264',
        },
      ],
    };
  },
};
```

---

## Step 3: Register Your Provider Slug

Open [`src/providers/registry.ts`](../src/providers/registry.ts) and add it to `PROVIDERS`:

```ts
import { exampleProvider } from './exampletv.js';

const PROVIDERS: Record<string, ExtensionProvider> = {
  [peertubeProvider.slug]: peertubeProvider,
  [owncastProvider.slug]: owncastProvider,
  [exampleProvider.slug]: exampleProvider,
};
```

Restart `npm run dev` and confirm `GET /health` now includes `"exampletv"` in `"providers"`.

---

## Step 4: Write Unit Tests

Open [`test/addon.test.ts`](../test/addon.test.ts), mock `globalThis.fetch` (remember to use `.mockImplementation(async () => new Response(...))` so each call gets an unread response body stream), and verify:
- `/resolve` canonicalizes URL variants to a single `normalized_key`
- `/check` distinguishes `live` vs `offline`
- `/streams` returns valid `hls` / `dash` / `http` variants
- Disallowed domains return HTTP `422` (`INVALID_URL`)

Run:
```bash
npm run typecheck && npm test
```

---

## Step 5: Publish an Extension Manifest JSON

Create `extensions/exampletv.json`:

```json
{
  "schema_version": 1,
  "id": "org.yourhandle.exampletv",
  "name": "ExampleTV Live Addon",
  "version": "1.1.0",
  "description": "Adds ExampleTV channel resolution and live HLS playback.",
  "maintainer": "yourhandle",
  "icon_url": "https://www.google.com/s2/favicons?domain=example.tv&sz=128",
  "tags": ["live", "exampletv"],
  "behavior_hints": {
    "adult": false,
    "configuration_required": false
  },
  "resolver": {
    "type": "remote_addon",
    "endpoint_base_url": "https://your-addon.example.com",
    "requires_user_token": false
  },
  "providers": [
    {
      "slug": "exampletv",
      "name": "ExampleTV",
      "accent_color": "#00A3FF",
      "domains": ["www.example.tv"],
      "url_hint": "https://www.example.tv/<channel>",
      "capabilities": {
        "url_match": true,
        "channel_resolve": true,
        "metadata": true,
        "live_check": true,
        "extract": true,
        "playback": true,
        "auth_config": false
      },
      "has_reliable_offline_signal": true,
      "notes": "Paste any public https://www.example.tv/<channel> link."
    }
  ]
}
```

### Important Manifest Rules
- Keep `slug` lowercase (`[a-z0-9_-]{2,64}`) and identical to `provider.slug` in TypeScript.
- Include **all domains** users can paste inside `providers[].domains` (Tuner checks domain ownership before forwarding requests to your addon).
- Set `"endpoint_base_url"` to your deployed **HTTPS** server URL when sharing on GitHub (`http://localhost:8787` only works on local development backends).
- Never commit API keys or `ADDON_ACCESS_TOKEN` inside JSON manifests.
