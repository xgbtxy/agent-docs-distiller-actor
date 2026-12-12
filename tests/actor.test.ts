import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { runActor } from '../src/actor.js';
import type { FetchLike } from '../src/discovery.js';
import type { DistilledPage, PageErrorItem, RunSummary } from '../src/types.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixturesDir = resolve(__dirname, '../fixtures');

const sampleDocs = readFileSync(resolve(fixturesDir, 'sample-docs.html'), 'utf-8');
const sampleAuth = readFileSync(resolve(fixturesDir, 'sample-auth.html'), 'utf-8');
const llmsTxt = readFileSync(resolve(fixturesDir, 'llms.txt'), 'utf-8');
const openApiJson = readFileSync(resolve(fixturesDir, 'openapi.json'), 'utf-8');
const sitemapXml = readFileSync(resolve(fixturesDir, 'sitemap.xml'), 'utf-8');

function createFixtureFetch(): FetchLike {
  const responses: Record<string, { status: number; body: string }> = {
    'https://docs.acme-agent.test/docs/api': { status: 200, body: sampleDocs },
    'https://docs.acme-agent.test/docs/auth': { status: 200, body: sampleAuth },
    'https://docs.acme-agent.test/llms.txt': { status: 200, body: llmsTxt },
    'https://docs.acme-agent.test/openapi.json': { status: 200, body: openApiJson },
  };

  return async (url) => {
    const hit = responses[url];
    if (!hit) {
      return { ok: false, status: 404, text: async () => 'Not Found' };
    }
    return {
      ok: hit.status >= 200 && hit.status < 300,
      status: hit.status,
      text: async () => hit.body,
    };
  };
}

describe('runActor', () => {
  it('rejects invalid input (empty urls or non-http scheme)', async () => {
    await expect(runActor({ urls: [] })).rejects.toThrow();
    await expect(runActor({ urls: ['ftp://example.com/file'] })).rejects.toThrow();
  });

  it.each([
    ['openapi.json', 'openapi', '{"openapi":"3.1.0","info":{"title":"Guide"},"paths":{}}'],
    ['llms.txt', 'llms.txt', '# Guide\n\n## Chapters'],
    ['llms-full.txt', 'llms-full.txt', '# Guide\n\n## Full text'],
  ])('counts repeated references to a versioned %s link once', async (name, type, body) => {
    const url = 'https://guide.example.test/manual/intro';
    const specUrl = 'https://guide.example.test/v2/' + name + '?version=2';
    const html = `<head><base href="../v2/"><link rel="alternate" href="${name}?version=2"></head>
      <main><a href="${name}?version=2#notes">Notes</a><a href="./${name}?version=2">Full</a></main>`;
    const requests: string[] = [];
    const fetchFn: FetchLike = async (target) => {
      requests.push(target);
      const text = target === url ? html : target === specUrl ? body : '';
      return { ok: !!text, status: text ? 200 : 404, text: async () => text };
    };
    const charge = vi.fn(async (_event: { eventName: string; count: number }) => ({}));
    const { items, summary } = await runActor(
      { urls: [url], discoverSpecs: true, followDocLinks: true, includeLinks: true },
      { fetchFn, chargeClient: { charge }, pushData: async () => {}, setValue: async () => {} },
    );

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ links: [specUrl], discoveredSpecs: [{ url: specUrl, type }] });
    expect(requests.filter(target => target === specUrl)).toHaveLength(1);
    expect(summary.specsDiscovered).toBe(1);
    expect(charge.mock.calls.filter(([event]) => event.eventName === 'spec-discovered')).toEqual([
      [{ eventName: 'spec-discovered', count: 1 }],
    ]);
  });

  it('does not report or count HTTP 200 HTML fallbacks as llms documents', async () => {
    const origin = 'https://notes.example.test';
    const url = origin + '/start';
    const content = new Map([
      [url, '<main>Quick start</main>'],
      [origin + '/llms.txt', '\uFEFF\n<!doctype html><html><body>Welcome</body></html>'],
      [origin + '/llms-full.txt', '  <HTML lang="en"><body>Home</body></HTML>'],
    ]);
    const fetchFn: FetchLike = async target => {
      const body = content.get(target);
      return { ok: !!body, status: body ? 200 : 404, text: async () => body ?? '' };
    };
    const charge = vi.fn(async (_event: { eventName: string; count: number }) => ({}));
    const run = () => runActor(
      { urls: [url], discoverSpecs: true },
      { fetchFn, chargeClient: { charge }, pushData: async () => {}, setValue: async () => {} },
    );

    const fallbacks = await run();
    expect(fallbacks.summary).toMatchObject({ pagesProcessed: 1, specsDiscovered: 0 });
    expect(fallbacks.items[0]).toMatchObject({ discoveredSpecs: [] });
    expect(charge.mock.calls.some(([event]) => event.eventName === 'spec-discovered')).toBe(false);

    content.set(origin + '/llms.txt', '# Guide\n\n## Elements\n- [HTML](html.md): Using `<HTML>`');
    const mixed = await run();
    expect(mixed.summary.specsDiscovered).toBe(1);
    expect(mixed.items[0]).toMatchObject({
      discoveredSpecs: [{ type: 'llms.txt', title: 'Guide', linkCount: 1 }],
    });
    expect(charge.mock.calls.filter(([event]) => event.eventName === 'spec-discovered')).toEqual([
      [{ eventName: 'spec-discovered', count: 1 }],
    ]);
  });

  it('collects new references on later pages without repeating earlier requests or mutating prior results', async () => {
    const origin = 'https://library.example.test';
    const urls = ['/start', '/catalog', '/end'].map(path => origin + path);
    const catalog = origin + '/catalog/llms.txt';
    const missing = origin + '/other/llms.txt';
    const content = new Map([
      [urls[0], '<link href="/other/llms.txt" rel="alternate"><main>Start</main>'],
      [urls[1], '<link href="/catalog/llms.txt" rel="alternate"><main>Books</main>'],
      [urls[2], '<main><a href="/catalog/llms.txt">Books</a><a href="/other/llms.txt">More</a></main>'],
      [catalog, '# Catalog\n\n## Books'],
    ]);
    const requests: string[] = [];
    const fetchFn: FetchLike = async target => {
      requests.push(target);
      const text = content.get(target);
      return { ok: !!text, status: text ? 200 : 404, text: async () => text ?? '' };
    };
    const deps = {
      fetchFn,
      chargeClient: { charge: async () => ({}) },
      pushData: async () => {},
      setValue: async () => {},
    };

    const { items, summary } = await runActor({ urls, discoverSpecs: true, includeLinks: false }, deps);
    expect(summary.specsDiscovered).toBe(1);
    expect(items).toMatchObject([
      { discoveredSpecs: [] },
      { discoveredSpecs: [{ url: catalog }] },
      { discoveredSpecs: [{ url: catalog }] },
    ]);
    expect(requests).toContain(missing);
    expect(requests).toContain(catalog);
    expect(new Set(requests).size).toBe(requests.length);

    requests.length = 0;
    const capped = await runActor({ urls, discoverSpecs: true, maxTotalChargeUsd: 0.017 }, deps);
    expect(capped.summary.pagesProcessed).toBe(3);
    expect(capped.summary.specsDiscovered).toBe(0);
    expect(capped.summary.totalChargedUsd).toBeLessThanOrEqual(0.017);
    expect(requests).not.toContain(catalog);
  });

  it('distills pages, follows same-origin doc links, deduplicates spec charges, and tracks Actor.charge counts', async () => {
    const chargeMock = vi.fn(async () => ({}));
    const pushed: Array<DistilledPage | PageErrorItem> = [];
    let outputSummary: RunSummary | null = null;
    let llmsFullMd: string | null = null;
    let llmsFullOptions: { contentType?: string } | undefined;

    const { items, summary } = await runActor(
      {
        urls: ['https://docs.acme-agent.test/docs/api'],
        maxPages: 5,
        followDocLinks: true,
        discoverSpecs: true,
      },
      {
        fetchFn: createFixtureFetch(),
        chargeClient: { charge: chargeMock },
        pushData: async (item) => {
          pushed.push(item);
        },
        setValue: async (key, value, options) => {
          if (key === 'OUTPUT') outputSummary = value as RunSummary;
          if (key === 'LLMS_FULL.md') {
            llmsFullMd = value as string;
            llmsFullOptions = options;
          }
        },
      },
    );

    expect(pushed).toHaveLength(items.length);
    expect(outputSummary).toEqual(summary);
    expect(llmsFullOptions).toEqual({ contentType: 'text/markdown' });
    expect(llmsFullMd).toContain('# Distilled Documentation Bundle (LLMS_FULL.md)');
    expect(llmsFullMd).toContain('## Table of Contents');
    expect(llmsFullMd).toContain('https://docs.acme-agent.test/docs/api');
    expect(llmsFullMd).toContain('https://docs.acme-agent.test/docs/auth');
    expect(llmsFullMd).toContain('Estimated Total Tokens:');

    // 2 pages processed (/docs/api + /docs/auth), 2 specs (/llms.txt + /openapi.json), 0 failures
    expect(summary.pagesProcessed).toBe(2);
    expect(summary.pagesFailed).toBe(0);
    expect(summary.specsDiscovered).toBe(2);

    // Verify Actor.charge was called with exact event names and counts
    expect(chargeMock).toHaveBeenCalledWith({ eventName: 'actor-start', count: 1 });
    expect(chargeMock).toHaveBeenCalledWith({ eventName: 'spec-discovered', count: 2 });
    expect(chargeMock).toHaveBeenCalledWith({ eventName: 'page-distilled', count: 1 });
    expect(summary.charges.every((c) => c.mode === 'apify')).toBe(true);
    expect(summary.totalChargedUsd).toBeGreaterThan(0.02);
  });

  it('falls back cleanly to local-fallback charging when Actor.charge throws outside Apify cloud', async () => {
    const failingCharge = vi.fn(async () => {
      throw new Error('Not running on Apify platform');
    });

    const { items, summary } = await runActor(
      {
        urls: ['https://docs.acme-agent.test/docs/api', 'https://docs.acme-agent.test/missing'],
        maxPages: 5,
        followDocLinks: false,
        discoverSpecs: false,
      },
      {
        fetchFn: createFixtureFetch(),
        chargeClient: { charge: failingCharge },
        pushData: async () => {},
        setValue: async () => {},
      },
    );

    expect(items).toHaveLength(2);
    expect(summary.pagesProcessed).toBe(1);
    expect(summary.pagesFailed).toBe(1);
    expect(summary.charges.every((c) => c.mode === 'local-fallback')).toBe(true);
    // 1 actor-start ($0.002) + 1 page-distilled ($0.005) = $0.007 (failed 404 page is NOT charged!)
    expect(summary.totalChargedUsd).toBe(0.007);
  });

  it('ignores sitemap fragments for queued pages but keeps them in Markdown links', async () => {
    const origin = 'https://guide.example.test';
    const xml = `<urlset>
      <url><loc>${origin}/guide#one</loc></url>
      <url><loc>${origin}/guide#two</loc></url>
      <url><loc>${origin}/help</loc></url>
    </urlset>`;
    const requested: string[] = [];
    const charge = vi.fn(async () => ({}));
    const { items, summary } = await runActor(
      {
        urls: [`${origin}/guide`],
        sitemapSeed: true,
        followDocLinks: false,
        discoverSpecs: false,
        maxPages: 2,
        maxTotalChargeUsd: 0.012,
      },
      {
        fetchFn: async (url) => {
          requested.push(url);
          const body = url === `${origin}/sitemap.xml` ? xml : '<main><a href="/guide#two">Details</a></main>';
          return { ok: true, status: 200, text: async () => body };
        },
        chargeClient: { charge },
        pushData: async () => {},
        setValue: async () => {},
      },
    );

    expect(requested).toEqual([`${origin}/sitemap.xml`, `${origin}/guide`, `${origin}/help`]);
    expect(items[0]).toMatchObject({ markdown: expect.stringContaining(`[Details](${origin}/guide#two)`) });
    expect(summary.pagesProcessed).toBe(2);
    expect(summary.totalChargedUsd).toBeCloseTo(0.012);
    expect(charge).toHaveBeenCalledTimes(3); // One start and two distinct pages.
  });

  it('seeds same-origin URLs from sitemap.xml when sitemapSeed is enabled and respects maxPages', async () => {
    const requestedUrls: string[] = [];
    const baseFetch = createFixtureFetch();
    const sitemapFetch: FetchLike = async (url, init) => {
      requestedUrls.push(url);
      if (url === 'https://docs.acme-agent.test/sitemap.xml') {
        return { ok: true, status: 200, text: async () => sitemapXml };
      }
      return baseFetch(url, init);
    };

    // followDocLinks is false, so /docs/auth is ONLY reached via sitemap.xml seeding
    const { items, summary } = await runActor(
      {
        urls: ['https://docs.acme-agent.test/docs/api'],
        maxPages: 5,
        followDocLinks: false,
        sitemapSeed: true,
        discoverSpecs: false,
      },
      {
        fetchFn: sitemapFetch,
        chargeClient: { charge: async () => ({}) },
        pushData: async () => {},
        setValue: async () => {},
      },
    );

    expect(requestedUrls).toContain('https://docs.acme-agent.test/sitemap.xml');
    expect(requestedUrls).not.toContain('https://other-origin.test/docs/external');
    expect(summary.pagesProcessed).toBe(2);
    expect(items.map((i) => i.url)).toEqual([
      'https://docs.acme-agent.test/docs/api',
      'https://docs.acme-agent.test/docs/auth',
    ]);

    // When sitemapSeed is false, sitemap.xml should not be fetched
    requestedUrls.length = 0;
    const disabledRes = await runActor(
      {
        urls: ['https://docs.acme-agent.test/docs/api'],
        maxPages: 5,
        followDocLinks: false,
        sitemapSeed: false,
        discoverSpecs: false,
      },
      {
        fetchFn: sitemapFetch,
        chargeClient: { charge: async () => ({}) },
        pushData: async () => {},
        setValue: async () => {},
      },
    );
    expect(requestedUrls).not.toContain('https://docs.acme-agent.test/sitemap.xml');
    expect(disabledRes.summary.pagesProcessed).toBe(1);
  });

  it('enforces maxTotalChargeUsd spend cap across pages and spec discovery', async () => {
    const chargeMock = vi.fn(async () => ({}));

    // Cap at $0.007 => affords actor-start ($0.002) + 1 page-distilled ($0.005), stops before 2nd page & skips $0.01 specs
    const capped = await runActor(
      {
        urls: [
          'https://docs.acme-agent.test/docs/api',
          'https://docs.acme-agent.test/docs/auth',
        ],
        maxPages: 5,
        sitemapSeed: false,
        followDocLinks: true,
        discoverSpecs: true,
        maxTotalChargeUsd: 0.007,
      },
      {
        fetchFn: createFixtureFetch(),
        chargeClient: { charge: chargeMock },
        pushData: async () => {},
        setValue: async () => {},
      },
    );

    expect(capped.summary.pagesProcessed).toBe(1);
    expect(capped.summary.specsDiscovered).toBe(0);
    expect(capped.summary.totalChargedUsd).toBe(0.007);
    expect(capped.summary.totalChargedUsd).toBeLessThanOrEqual(0.007);
  });
});
