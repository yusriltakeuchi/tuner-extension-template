/**
 * @fileoverview Central registry mapping provider slugs to `ExtensionProvider` implementations.
 *
 * Notice how this single HTTP addon server hosts MULTIPLE providers side-by-side (`peertube` + `owncast`).
 * Each provider lives cleanly in its own module under `src/providers/`.
 *
 * How to add a 3rd provider:
 * 1. Create `src/providers/<your-platform>.ts` implementing `ExtensionProvider`.
 * 2. Import and add `[yourProvider.slug]: yourProvider` inside `PROVIDERS` below.
 * 3. Add a matching entry under `providers[]` inside your manifest in `extensions/`.
 */

import type { ExtensionProvider } from '../types.js';
import { owncastProvider } from './owncast.js';
import { peertubeProvider } from './peertube.js';

/**
 * Active provider lookup table keyed by lowercase `provider.slug`.
 */
const PROVIDERS: Record<string, ExtensionProvider> = {
  [peertubeProvider.slug]: peertubeProvider,
  [owncastProvider.slug]: owncastProvider,
};

/**
 * Looks up a registered provider handler by slug (case-insensitive, whitespace-trimmed).
 *
 * @param slug Provider slug sent by Tuner in `/resolve`, `/check`, or `/streams`.
 */
export function getProvider(slug: string): ExtensionProvider | undefined {
  return PROVIDERS[slug.trim().toLowerCase()];
}

/**
 * Lists all registered provider slugs (returned by `GET /health`).
 */
export function listProviderSlugs(): string[] {
  return Object.keys(PROVIDERS);
}
