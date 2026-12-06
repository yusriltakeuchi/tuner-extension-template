<div align="center">

<img src="docs/brand/logo.svg" alt="Tuner Extension Template logo" width="84" />

# Tuner Extension Template

**Open-source TypeScript + Hono starter kit for building stateless Remote Addons with multi-provider HLS/DASH streaming support.**

[![License: MIT](https://img.shields.io/badge/license-MIT-0F172A?style=flat-square)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?style=flat-square&logo=typescript&logoColor=white)](tsconfig.json)
[![Hono](https://img.shields.io/badge/Hono-v4-E36002?style=flat-square&logo=hono&logoColor=white)](src/app.ts)
[![Node.js 20+](https://img.shields.io/badge/node-20%2B-10B981?style=flat-square&logo=node.js&logoColor=white)](package.json)
[![Deploy: Workers | Docker](https://img.shields.io/badge/deploy-Workers%20%7C%20Docker-475569?style=flat-square)](#deploying-to-production)

[Quick Start](#quick-start) · [Included Providers](#included-providers) · [Tutorials](#tutorials) · [How It Works](#how-it-works) · [Security](#security--isolation) · [FAQ](#faq)

<br />

<img src="docs/brand/architecture-preview.svg" alt="Tuner Remote Addon stateless 3-endpoint architecture and included providers" width="880" />

</div>

---

Stop waiting for core app releases or exposing proprietary core infrastructure just to add support for a new streaming source. Build and self-host your own **Remote Addon** in clean TypeScript implementing three stateless HTTP JSON endpoints (`POST /resolve`, `POST /check`, `POST /streams`)—and share a single `extensions/*.json` manifest URL that users can import directly into Tuner.

## Why Remote Addons?

| Capability | What you get |
|---|---|
| **Two Real Extraction Patterns** | Ships with working **`peertube`** *(REST JSON API)* and **`owncast`** *(status probing + `#EXT-X-STREAM-INF` HLS parser)*—not toy stubs. |
| **Stateless 3-Endpoint Contract** | Only `POST /resolve`, `POST /check`, and `POST /streams` required. Zero database tables or persistent queues inside your addon. |
| **Multi-Runtime Portable Core** | Zero framework lock-in: runs identically on **Node.js**, **Docker**, and **Cloudflare Workers** free tier. |
| **Ready-to-Copy Manifests** | Includes standalone and combined packs under [`extensions/`](extensions/) ready for **Profile → Extension Repositories → Add Repository**. |
| **Full In-Code JSDoc** | Every interface, provider handler, router, and HTTP helper includes inline docblocks explaining *why* and *how* to customize cleanly. |
| **Built-In Safety Boundaries** | Strict HTTPS host allowlists (`assertAllowedHttpsUrl`), constant-time Bearer token auth, and gateway SSRF/header protections. |

---

## Quick Start

### 1. Clone, configure, and start locally

```bash
cp .env.example .env
npm install
npm run dev
```

Your addon starts at **`http://localhost:8787`** and automatically serves:
- Health check: `GET http://localhost:8787/health` → `{"status":"ok","providers":["peertube","owncast"]}`
- Combined pack manifest: `GET http://localhost:8787/extensions/community-pack.json`
- Individual manifests:
  - `GET http://localhost:8787/extensions/peertube-live.json`
  - `GET http://localhost:8787/extensions/owncast-live.json`

<details>
<summary><strong>Alternative setup — Docker or verification suite only</strong></summary>

```bash
# Run TypeScript check, Vitest tests, and compile dist/
npm run typecheck && npm test && npm run build

# Or build & run in Docker
docker build -t tuner-remote-addon .
docker run -p 8787:8787 -e ADDON_ACCESS_TOKEN=your-secret tuner-remote-addon
```

</details>

### 2. Import into Tuner

In your Tuner client app (**Profile → Extension Repositories → Add Repository**), paste one of your manifest URLs:

```text
http://localhost:8787/extensions/community-pack.json
```

*(In production, publish `extensions/*.json` on GitHub Raw with `resolver.endpoint_base_url` set to your deployed HTTPS addon URL. If `ADDON_ACCESS_TOKEN` is set, users enter that token under **Resolver Access Token**.)*

---

## Included Providers

| Provider | `slug` | Upstream Source | Pattern Demonstrated | Manifest |
|---|---|---|---|---|
| **PeerTube** | `peertube` | Federated instances (`framatube.org`, `peertube.tv`, `tube.tchncs.de`, `tilvids.com`) | Official REST JSON API (`/api/v1/videos/:id` & `/api/v1/video-channels/:name/videos`) returning HLS + MP4 URLs | [`peertube-live.json`](extensions/peertube-live.json) |
| **Owncast** | `owncast` | Open-source self-hosted servers (`watch.owncast.online` + custom hosts) | Concurrent `/api/config` + `/api/status` probing and `#EXT-X-STREAM-INF` HLS master playlist parsing | [`owncast-live.json`](extensions/owncast-live.json) |
| **Combined Pack** | `peertube`, `owncast` | Both sources above | Multi-provider manifest unlocking multiple platforms from one repository URL | [`community-pack.json`](extensions/community-pack.json) |

---

## How It Works

Every channel follows three deterministic HTTP calls between Tuner's backend gateway and your stateless addon:

1. **`POST /resolve`** — Called once when adding/previewing a channel. Validates the pasted URL against your allowlist, maps URL variations (for example `/videos/watch/...` → `/w/...`) to a canonical `normalized_key`, and returns title/author/artwork preview metadata.
2. **`POST /check`** — Called on manual refresh or background watcher polls. Probes upstream APIs quickly (`8s` timeout) and returns `"live"` or `"offline"` along with current stream title and category.
3. **`POST /streams`** — Called only when the user hits **Play**. Extracts ordered direct playable `.m3u8`, `.mpd`, or `.mp4` variants (`Auto (HLS)` adaptive master first, followed by concrete bitrates).

See [`docs/PROTOCOL.md`](docs/PROTOCOL.md) for the exact request/response schemas and error mapping table.

---

## Tutorials

### Live Endpoint Cookbook (`curl`)

Test both built-in providers against real public streams right after starting `npm run dev`:

```bash
# ── Owncast Live Example (watch.owncast.online) ──────────────────────────────
# 1. Resolve canonical URL & server preview
curl -s -X POST http://localhost:8787/resolve \
  -H 'Content-Type: application/json' \
  -d '{"provider":"owncast","url":"https://watch.owncast.online"}'

# 2. Check live broadcast status
curl -s -X POST http://localhost:8787/check \
  -H 'Content-Type: application/json' \
  -d '{"provider":"owncast","canonical_url":"https://watch.owncast.online"}'

# 3. Extract parsed HLS master + quality variants
curl -s -X POST http://localhost:8787/streams \
  -H 'Content-Type: application/json' \
  -d '{"provider":"owncast","canonical_url":"https://watch.owncast.online"}'

# ── PeerTube Video Example (framatube.org) ───────────────────────────────────
curl -s -X POST http://localhost:8787/resolve \
  -H 'Content-Type: application/json' \
  -d '{"provider":"peertube","url":"https://framatube.org/w/1hMTGzVnaX57qcppwzSqJh"}'

curl -s -X POST http://localhost:8787/streams \
  -H 'Content-Type: application/json' \
  -d '{"provider":"peertube","canonical_url":"https://framatube.org/w/1hMTGzVnaX57qcppwzSqJh"}'
```

### Add Your Own Platform in 4 Steps

1. **Create your provider** in `src/providers/<slug>.ts` implementing [`ExtensionProvider`](src/types.ts) (copy `peertube.ts` for JSON APIs or `owncast.ts` for `.m3u8` master playlists) and validate URLs with [`assertAllowedHttpsUrl`](src/utils/http.ts).
2. **Register the slug** in [`src/providers/registry.ts`](src/providers/registry.ts) (`[myProvider.slug]: myProvider`).
3. **Add unit tests** inside [`test/addon.test.ts`](test/addon.test.ts) using mocked `fetch()` responses.
4. **Create a manifest** inside [`extensions/`](extensions/) pointing `"resolver.type"` to `"remote_addon"` and `"endpoint_base_url"` to your deployed HTTPS server.

Read the complete developer walkthrough in [`docs/BUILDING_A_PROVIDER.md`](docs/BUILDING_A_PROVIDER.md).

---

<a id="deploying-to-production"></a>
## Deploying to Production

| Target | Entrypoint | Command / Configuration |
|---|---|---|
| **Cloudflare Workers** *(free-tier friendly)* | [`src/worker.ts`](src/worker.ts) | `npm run worker:deploy` · set secret via `npx wrangler secret put ADDON_ACCESS_TOKEN` |
| **Node.js / VPS / Railway / Fly.io** | [`src/server.ts`](src/server.ts) | `npm run build && npm start` behind HTTPS reverse proxy (Caddy, Nginx, Cloudflare) |
| **Docker Container** | [`Dockerfile`](Dockerfile) | `docker build -t tuner-remote-addon . && docker run -p 8787:8787 tuner-remote-addon` |

> **Important:** Production Tuner backends require `https://` for both your repository `index.json` URL and `resolver.endpoint_base_url`.

---

## Security & Isolation

| Layer | Protection Enforced |
|---|---|
| **Addon Host Allowlist** | Upstream `fetch()` calls require `https://` and reject unlisted hosts (`422 INVALID_URL`) so addons cannot act as SSRF proxies. |
| **Manifest & Secret Hygiene** | Never commit secrets into `extensions/*.json`; enable `ADDON_ACCESS_TOKEN` and `"requires_user_token": true` so users supply tokens privately. |
| **Tuner Gateway Checks** | Tuner blocks loopback/private/link-local IPs (`127.0.0.1`, `10.x`, `169.254.169.254`), disables HTTP redirects, caps responses at 512 KB, and strips privileged headers (`Host`, `Cookie`, `Authorization`, `X-Service-Token`). |
| **Database Isolation** | Third-party addon providers are isolated per repository (`addon_{repo_id}_{slug}`, `is_published = false`) so community packs can never hijack built-in providers or leak across accounts. |

---

## Project Structure

```text
tuner-extension-template/
├── docs/
│   ├── brand/                   # SVG logo & architecture overview banner
│   ├── BUILDING_A_PROVIDER.md   # Complete developer guide for adding platform #3+
│   └── PROTOCOL.md              # Stateless v1 HTTP JSON & error contract
├── extensions/
│   ├── community-pack.json      # Multi-provider pack (PeerTube + Owncast)
│   ├── owncast-live.json        # Single-provider manifest (Owncast)
│   └── peertube-live.json       # Single-provider manifest (PeerTube)
├── src/
│   ├── providers/
│   │   ├── owncast.ts           # Status JSON API + HLS #EXT-X-STREAM-INF parser
│   │   ├── peertube.ts          # REST JSON API multi-host video/channel extractor
│   │   └── registry.ts          # Provider slug registry
│   ├── utils/
│   │   └── http.ts              # Shared SSRF allowlist, fetch helpers, env host parser
│   ├── app.ts                   # Shared Hono router, Bearer guard, error normalizer
│   ├── server.ts                # Node.js / Docker entrypoint (+ /extensions/:file)
│   ├── worker.ts                # Cloudflare Workers fetch entrypoint
│   └── types.ts                 # Fully documented TypeScript protocol contracts
└── test/
    └── addon.test.ts            # Vitest suite (PeerTube + Owncast + Auth + SSRF)
```

---

## FAQ

<details>
<summary><strong>Can I serve multiple streaming platforms from one deployment?</strong></summary>

Yes. Register as many `ExtensionProvider` modules as you want in `src/providers/registry.ts` and list all of their slugs under `providers[]` inside a single manifest like [`extensions/community-pack.json`](extensions/community-pack.json).

</details>

<details>
<summary><strong>Does my addon need a database or Redis cache?</strong></summary>

No. The Remote Addon v1 protocol is completely stateless—Tuner handles channel storage, background live-check scheduling, per-user encrypted tokens, and short-lived variant caching on its side.

</details>

<details>
<summary><strong>How do I protect a private addon so random people cannot use my bandwidth?</strong></summary>

Set `ADDON_ACCESS_TOKEN` in your server environment (or via `wrangler secret put ADDON_ACCESS_TOKEN`) and set `"requires_user_token": true` in your manifest JSON. Requests without a matching `Authorization: Bearer <token>` header are rejected with `401 AUTH_OR_ACCESS_REQUIRED`.

</details>

<details>
<summary><strong>Why is this template separate from Tuner's core backend?</strong></summary>

Keeping this template 100% independent lets contributors inspect, fork, and deploy custom platforms cleanly using standard HTTP/JSON APIs, RSS feeds, or HLS playlist parsers without coupling to private backend infrastructure.

</details>

---

## Documentation

| Guide | Covers |
|---|---|
| [`docs/BUILDING_A_PROVIDER.md`](docs/BUILDING_A_PROVIDER.md) | Choosing an extraction pattern, full skeleton, unit test mocks, and publishing `extensions/*.json` |
| [`docs/PROTOCOL.md`](docs/PROTOCOL.md) | Complete HTTP payloads for `/resolve`, `/check`, `/streams`, error mapping, and security limits |

## Contributing & Testing

Run static type checks, unit/route tests, and production compilation before opening a PR:

```bash
npm run typecheck && npm test && npm run build
```

## License

[MIT](LICENSE). Platform names and example public instances (`PeerTube`, `Owncast`) belong to their respective open-source communities and projects.
