/**
 * @fileoverview Node.js / Docker HTTP server entrypoint using `@hono/node-server`.
 *
 * Environment variables (loaded via `--env-file=.env` in `npm run dev` or Docker `-e`):
 * - `PORT`                  — HTTP listening port (default `8787`)
 * - `HOST`                  — Bind interface (default `0.0.0.0`)
 * - `ADDON_ACCESS_TOKEN`    — Optional Bearer token protecting `/resolve`, `/check`, `/streams`
 * - `PEERTUBE_ALLOWED_HOSTS`— Comma-separated PeerTube instance hostnames
 * - `OWNCAST_ALLOWED_HOSTS` — Comma-separated Owncast server hostnames
 *
 * In Node/Docker mode, JSON manifests inside `extensions/*.json` are also served at
 * `GET /extensions/<file>.json` for zero-setup local testing.
 */

import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createAddonApp } from './app.js';
import { parseHostList } from './utils/http.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const extensionsDir = resolve(__dirname, '../extensions');

const app = createAddonApp({
  accessToken: process.env.ADDON_ACCESS_TOKEN,
  providerAllowedHosts: {
    peertube: parseHostList(process.env.PEERTUBE_ALLOWED_HOSTS),
    owncast: parseHostList(process.env.OWNCAST_ALLOWED_HOSTS),
  },
  loadManifest: async (filename) => {
    try {
      return await readFile(resolve(extensionsDir, filename), 'utf8');
    } catch {
      return null;
    }
  },
});

const port = Number(process.env.PORT ?? 8787);
const hostname = process.env.HOST ?? '0.0.0.0';

serve({ fetch: app.fetch, port, hostname }, (info) => {
  console.log(`Remote Addon server listening on http://${hostname}:${info.port}`);
});
