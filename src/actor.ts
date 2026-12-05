import { Actor } from 'apify';
import { ChargeTracker, type ChargeClient } from './charging.js';
import { discoverSpecsForOrigin, fetchSitemapSeedUrls, type FetchLike } from './discovery.js';
import { distillHtml } from './distiller.js';
import {
  ActorInputSchema,
  type DiscoveredSpec,
  type DistilledPage,
  type PageErrorItem,
  type RawActorInput,
  type RunSummary,
} from './types.js';

export interface ActorDeps {
  fetchFn?: FetchLike;
  chargeClient?: ChargeClient;
  pushData?: (item: DistilledPage | PageErrorItem) => Promise<void>;
  setValue?: (
    key: string,
    value: RunSummary | string,
    options?: { contentType?: string },
  ) => Promise<void>;
}

/**
 * Synthesizes all successfully distilled pages into a single RAG-ready Markdown bundle
 * with a Table of Contents and per-page / total token estimates.
 */
export function buildLlmsFullMarkdown(pages: DistilledPage[]): string {
  const totalTokens = pages.reduce((sum, page) => sum + page.estimatedTokens, 0);
  const lines: string[] = [
    '# Distilled Documentation Bundle (LLMS_FULL.md)',
    '',
    `- **Pages Distilled:** ${pages.length}`,
    `- **Estimated Total Tokens:** ~${totalTokens}`,
    `- **Generated At:** ${new Date().toISOString()}`,
    '',
    '## Table of Contents',
    '',
  ];

  if (pages.length === 0) {
    lines.push('_No pages were successfully distilled in this run._');
    return lines.join('\n');
  }

  pages.forEach((page, index) => {
    const label = page.title || page.url;
    lines.push(`${index + 1}. [${label}](${page.url}) (~${page.estimatedTokens} tokens)`);
  });

  for (const page of pages) {
    const heading = page.title || page.url;
    lines.push('', '---', '', `## ${heading}`, '');
    lines.push(`> Source: ${page.url} | Estimated Tokens: ~${page.estimatedTokens}`);
    if (page.description) {
      lines.push(`> ${page.description}`);
    }
    lines.push('', page.markdown.trim());
  }

  return lines.join('\n').trimEnd() + '\n';
}

const defaultFetch: FetchLike = async (url, init) => {
  const res = await fetch(url, {
    signal: init?.signal,
    headers: {
      'user-agent': 'Apify-Agent-Docs-Distiller/1.0 (+https://apify.com)',
      accept: 'text/html,application/json,text/plain;q=0.9,*/*;q=0.8',
    },
  });
  return {
    ok: res.ok,
    status: res.status,
    text: () => res.text(),
  };
};

async function fetchWithTimeout(
  url: string,
  fetchFn: FetchLike,
  timeoutMs: number,
): Promise<{ ok: boolean; status: number; body: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, { signal: controller.signal });
    const body = await res.text();
    return { ok: res.ok, status: res.status, body };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Core Actor workflow: validates input, charges actor-start, fetches & distills pages
 * up to maxPages, discovers llms.txt & OpenAPI specs per origin, charges PPE events,
 * and persists dataset items + OUTPUT run summary.
 */
export async function runActor(rawInput: RawActorInput | unknown, deps: ActorDeps = {}): Promise<{
  items: Array<DistilledPage | PageErrorItem>;
  summary: RunSummary;
}> {
  const input = ActorInputSchema.parse(rawInput);
  const fetchFn = deps.fetchFn ?? defaultFetch;
  const tracker = new ChargeTracker(deps.chargeClient);
  const pushData = deps.pushData ?? (async (item) => Actor.pushData(item));
  const setValue =
    deps.setValue ?? (async (key, value, options) => Actor.setValue(key, value, options));

  await tracker.safeCharge('actor-start', 1);

  const queue: string[] = [...new Set(input.urls)];
  const visited = new Set<string>();
  const seededOrigins = new Set<string>();

  if (input.sitemapSeed) {
    for (const seedUrl of input.urls) {
      if (queue.length >= input.maxPages) break;
      const origin = new URL(seedUrl).origin;
      if (seededOrigins.has(origin)) continue;
      seededOrigins.add(origin);

      const remainingBudget = Math.max(0, input.maxPages - queue.length);
      if (remainingBudget === 0) break;

      const sitemapUrls = await fetchSitemapSeedUrls(
        origin,
        fetchFn,
        input.requestTimeoutMs,
        input.maxPages,
      );
      for (const candidate of sitemapUrls) {
        if (queue.length >= input.maxPages) break;
        if (!queue.includes(candidate)) {
          queue.push(candidate);
        }
      }
    }
  }
  const originSpecsCache = new Map<string, DiscoveredSpec[]>();
  const chargedSpecUrls = new Set<string>();

  const items: Array<DistilledPage | PageErrorItem> = [];
  let pagesProcessed = 0;
  let pagesFailed = 0;

  while (queue.length > 0 && pagesProcessed + pagesFailed < input.maxPages) {
    const url = queue.shift()!;
    if (visited.has(url)) continue;
    visited.add(url);

    try {
      const { ok, status, body } = await fetchWithTimeout(url, fetchFn, input.requestTimeoutMs);
      if (!ok) {
        pagesFailed += 1;
        const errItem: PageErrorItem = {
          url,
          statusCode: status,
          error: `HTTP ${status}`,
          fetchedAt: new Date().toISOString(),
        };
        items.push(errItem);
        await pushData(errItem);
        continue;
      }

      const distilled = distillHtml(body, url, {
        extractTables: input.extractTables,
        includeLinks: input.includeLinks,
        maxMarkdownChars: input.maxMarkdownChars,
      });

      let discoveredSpecs: DiscoveredSpec[] = [];
      if (input.discoverSpecs) {
        const origin = new URL(url).origin;
        if (!originSpecsCache.has(origin)) {
          const specs = await discoverSpecsForOrigin(
            origin,
            distilled.candidateSpecUrls,
            fetchFn,
            input.requestTimeoutMs,
          );
          originSpecsCache.set(origin, specs);
          const newlyFound = specs.filter((s) => !chargedSpecUrls.has(s.url));
          if (newlyFound.length > 0) {
            for (const s of newlyFound) chargedSpecUrls.add(s.url);
            await tracker.safeCharge('spec-discovered', newlyFound.length);
          }
        }
        discoveredSpecs = originSpecsCache.get(origin) ?? [];
      }

      if (input.followDocLinks) {
        for (const nextUrl of distilled.sameOriginDocLinks) {
          if (!visited.has(nextUrl) && !queue.includes(nextUrl)) {
            queue.push(nextUrl);
          }
        }
      }

      const pageItem: DistilledPage = {
        url,
        statusCode: status,
        title: distilled.title,
        description: distilled.description,
        markdown: distilled.markdown,
        estimatedTokens: distilled.estimatedTokens,
        truncated: distilled.truncated,
        headings: distilled.headings,
        tables: distilled.tables,
        links: distilled.links,
        jsonLdTypes: distilled.jsonLdTypes,
        discoveredSpecs,
        fetchedAt: new Date().toISOString(),
      };

      pagesProcessed += 1;
      await tracker.safeCharge('page-distilled', 1);
      items.push(pageItem);
      await pushData(pageItem);
    } catch (err) {
      pagesFailed += 1;
      const errItem: PageErrorItem = {
        url,
        error: err instanceof Error ? err.message : String(err),
        fetchedAt: new Date().toISOString(),
      };
      items.push(errItem);
      await pushData(errItem);
    }
  }

  const summary: RunSummary = {
    pagesProcessed,
    pagesFailed,
    specsDiscovered: chargedSpecUrls.size,
    charges: tracker.getRecords(),
    totalChargedUsd: tracker.getTotalChargedUsd(),
    finishedAt: new Date().toISOString(),
  };

  const distilledPages = items.filter(
    (item): item is DistilledPage => 'markdown' in item,
  );
  const combinedMarkdown = buildLlmsFullMarkdown(distilledPages);

  await setValue('OUTPUT', summary);
  await setValue('LLMS_FULL.md', combinedMarkdown, { contentType: 'text/markdown' });
  return { items, summary };
}
