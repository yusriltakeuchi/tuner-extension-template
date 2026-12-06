/**
 * @fileoverview End-to-end Vitest suite verifying both starter providers (`peertube` & `owncast`),
 * Bearer authentication, HLS master playlist parsing, and host allowlist security checks.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAddonApp } from '../src/app.js';

describe('Remote Addon API (PeerTube + Owncast)', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('serves health endpoint listing all registered provider slugs', async () => {
    const app = createAddonApp();
    const res = await app.request('/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      status: 'ok',
      providers: ['peertube', 'owncast'],
    });
  });

  it('enforces Bearer token authentication when ADDON_ACCESS_TOKEN is configured', async () => {
    const app = createAddonApp({ accessToken: 'super-secret-token' });
    const unauth = await app.request('/resolve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'peertube',
        url: 'https://framatube.org/w/1hMTGzVnaX57qcppwzSqJh',
      }),
    });
    expect(unauth.status).toBe(401);
  });

  it('resolves, checks, and extracts HLS variants from PeerTube public REST API', async () => {
    const samplePayload = {
      uuid: '02582e8f-fce5-41fc-b3ff-c20e62ac1cd4',
      shortUUID: '1hMTGzVnaX57qcppwzSqJh',
      name: 'Open Source Live Broadcast',
      isLive: true,
      category: { label: 'Science & Technology' },
      thumbnailPath: '/lazy-static/thumbnails/thumb.jpg',
      channel: {
        displayName: 'Framatube Channel',
        avatars: [{ width: 120, fileUrl: 'https://framatube.org/lazy-static/avatars/ava.png' }],
      },
      streamingPlaylists: [
        {
          playlistUrl: 'https://media.example.org/hls/master.m3u8',
          files: [
            {
              width: 1280,
              height: 720,
              resolution: { label: '720p' },
              playlistUrl: 'https://media.example.org/hls/720.m3u8',
            },
          ],
        },
      ],
    };

    globalThis.fetch = vi.fn().mockImplementation(async () =>
      new Response(JSON.stringify(samplePayload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    ) as typeof fetch;

    const app = createAddonApp({ accessToken: 'dev-token' });
    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: 'Bearer dev-token',
    };

    const resolveRes = await app.request('/resolve', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        provider: 'peertube',
        url: 'https://framatube.org/videos/watch/1hMTGzVnaX57qcppwzSqJh',
      }),
    });
    expect(resolveRes.status).toBe(200);
    expect(await resolveRes.json()).toEqual({
      canonical_url: 'https://framatube.org/w/1hMTGzVnaX57qcppwzSqJh',
      normalized_key: 'framatube.org:1hMTGzVnaX57qcppwzSqJh',
      title: 'Open Source Live Broadcast',
      author: 'Framatube Channel',
      avatar_url: 'https://framatube.org/lazy-static/avatars/ava.png',
      thumbnail_url: 'https://framatube.org/lazy-static/thumbnails/thumb.jpg',
    });

    const checkRes = await app.request('/check', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        provider: 'peertube',
        canonical_url: 'https://framatube.org/w/1hMTGzVnaX57qcppwzSqJh',
      }),
    });
    expect(checkRes.status).toBe(200);
    const checkJson = await checkRes.json();
    expect(checkJson.status).toBe('live');
    expect(checkJson.reason_code).toBe('STREAMS_AVAILABLE');

    const streamsRes = await app.request('/streams', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        provider: 'peertube',
        canonical_url: 'https://framatube.org/w/1hMTGzVnaX57qcppwzSqJh',
      }),
    });
    expect(streamsRes.status).toBe(200);
    const streamsJson = await streamsRes.json();
    expect(streamsJson.streams).toHaveLength(2);
    expect(streamsJson.streams[0]).toMatchObject({
      id: 'hls-master',
      url: 'https://media.example.org/hls/master.m3u8',
      protocol: 'hls',
    });
  });

  it('resolves, checks, and parses HLS master variants from Owncast public endpoints', async () => {
    const masterPlaylist = [
      '#EXTM3U',
      '#EXT-X-VERSION:6',
      '#EXT-X-STREAM-INF:BANDWIDTH=1240800,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2"',
      '0/stream.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=4540800,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2"',
      '1/stream.m3u8',
    ].join('\n');

    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/config')) {
        return new Response(
          JSON.stringify({
            name: 'Owncast TV',
            logo: '/logo',
            tags: ['opensource', 'livestreaming'],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/status')) {
        return new Response(
          JSON.stringify({
            online: true,
            streamTitle: 'Community Demo Stream',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/hls/stream.m3u8')) {
        return new Response(masterPlaylist, {
          status: 200,
          headers: { 'Content-Type': 'application/vnd.apple.mpegurl' },
        });
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const app = createAddonApp();

    const resolveRes = await app.request('/resolve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'owncast',
        url: 'https://watch.owncast.online/embed/video',
      }),
    });
    expect(resolveRes.status).toBe(200);
    expect(await resolveRes.json()).toEqual({
      canonical_url: 'https://watch.owncast.online',
      normalized_key: 'watch.owncast.online',
      title: 'Community Demo Stream',
      author: 'Owncast TV',
      avatar_url: 'https://watch.owncast.online/logo',
      thumbnail_url: 'https://watch.owncast.online/thumbnail.jpg',
    });

    const checkRes = await app.request('/check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'owncast',
        canonical_url: 'https://watch.owncast.online',
      }),
    });
    expect(checkRes.status).toBe(200);
    expect(await checkRes.json()).toMatchObject({
      status: 'live',
      reason_code: 'STREAMS_AVAILABLE',
      category: 'opensource',
    });

    const streamsRes = await app.request('/streams', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'owncast',
        canonical_url: 'https://watch.owncast.online',
      }),
    });
    expect(streamsRes.status).toBe(200);
    const streamsBody = await streamsRes.json();
    expect(streamsBody.streams).toHaveLength(3);
    expect(streamsBody.streams[0]).toMatchObject({
      id: 'hls-master',
      url: 'https://watch.owncast.online/hls/stream.m3u8',
      protocol: 'hls',
    });
    // Highest bitrate quality sorted immediately after Auto (HLS)
    expect(streamsBody.streams[1]).toMatchObject({
      url: 'https://watch.owncast.online/hls/1/stream.m3u8',
      bandwidth_bps: 4540800,
      resolution: '1280x720',
      codec: 'h264',
    });
  });

  it('rejects disallowed hosts on both providers with 422 INVALID_URL', async () => {
    const app = createAddonApp();

    for (const provider of ['peertube', 'owncast']) {
      const res = await app.request('/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider,
          url: 'https://evil-unlisted.example.org/w/abc123',
        }),
      });
      expect(res.status).toBe(422);
      const body = await res.json();
      expect(body.error.code).toBe('INVALID_URL');
    }
  });
});
