import type { DiscoveredSpec, SpecType } from './types.js';

export type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  text: () => Promise<string>;
}>;

const DEFAULT_PROBE_PATHS: Array<{ path: string; type: SpecType }> = [
  { path: '/llms.txt', type: 'llms.txt' },
  { path: '/llms-full.txt', type: 'llms-full.txt' },
  { path: '/openapi.json', type: 'openapi' },
  { path: '/swagger.json', type: 'openapi' },
];

function inferSpecType(url: string): SpecType {
  const lower = url.toLowerCase();
  if (lower.endsWith('llms-full.txt')) return 'llms-full.txt';
  if (lower.endsWith('llms.txt')) return 'llms.txt';
  return 'openapi';
}

function parseLlmsTxt(url: string, type: 'llms.txt' | 'llms-full.txt', body: string): DiscoveredSpec | null {
  const trimmed = body.trim();
  if (!trimmed || trimmed.startsWith('<!DOCTYPE') || trimmed.startsWith('<html')) {
    return null;
  }

  const lines = trimmed.split(/\r?\n/);
  const h1 = lines.find((l) => l.startsWith('# '))?.slice(2).trim();
  const linkCount = (trimmed.match(/\[[^\]]+\]\(https?:\/\/[^)]+\)/g) ?? []).length;
  const sectionCount = lines.filter((l) => l.startsWith('## ')).length;

  return {
    type,
    url,
    title: h1 || type,
    linkCount,
    summary: `Found ${linkCount} markdown links across ${sectionCount} sections`,
  };
}

function parseOpenApiJson(url: string, body: string): DiscoveredSpec | null {
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    const specVersion =
      (typeof parsed.openapi === 'string' && parsed.openapi) ||
      (typeof parsed.swagger === 'string' && parsed.swagger) ||
      undefined;

    if (!specVersion && !parsed.paths) {
      return null;
    }

    const info = (parsed.info && typeof parsed.info === 'object' ? parsed.info : {}) as Record<string, unknown>;
    const title = typeof info.title === 'string' ? info.title : 'OpenAPI Specification';
    const pathsObj = parsed.paths && typeof parsed.paths === 'object' ? (parsed.paths as Record<string, unknown>) : {};
    const endpointCount = Object.keys(pathsObj).length;

    return {
      type: 'openapi',
      url,
      title,
      specVersion: specVersion ?? 'unknown',
      endpointCount,
      summary: `${title} (${specVersion ?? 'OpenAPI'}) with ${endpointCount} paths`,
    };
  } catch {
    return null;
  }
}

/**
 * Probes standard origin endpoints and HTML-referenced spec URLs for llms.txt & OpenAPI specs.
 */
export async function discoverSpecsForOrigin(
  origin: string,
  candidateUrls: string[],
  fetchFn: FetchLike,
  timeoutMs: number,
): Promise<DiscoveredSpec[]> {
  const probeTargets = new Map<string, SpecType>();
  for (const item of DEFAULT_PROBE_PATHS) {
    probeTargets.set(`${origin}${item.path}`, item.type);
  }
  for (const url of candidateUrls) {
    if (!probeTargets.has(url)) {
      probeTargets.set(url, inferSpecType(url));
    }
  }

  const discovered: DiscoveredSpec[] = [];

  await Promise.all(
    [...probeTargets.entries()].map(async ([targetUrl, type]) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetchFn(targetUrl, { signal: controller.signal });
        if (!res.ok) return;
        const body = await res.text();
        const spec =
          type === 'openapi'
            ? parseOpenApiJson(targetUrl, body)
            : parseLlmsTxt(targetUrl, type, body);
        if (spec) {
          discovered.push(spec);
        }
      } catch {
        // Probe failures are expected for missing optional spec endpoints
      } finally {
        clearTimeout(timer);
      }
    }),
  );

  return discovered.sort((a, b) => a.url.localeCompare(b.url));
}

const NON_DOC_ASSET_EXT_RE = /\.(xml|png|jpe?g|gif|svg|webp|ico|css|js|mjs|woff2?|ttf|eot|pdf|zip|tar|gz)$/i;

/**
 * Extracts same-origin documentation URLs from a sitemap.xml body without heavy XML dependencies.
 */
export function parseSitemapUrls(xmlBody: string, origin: string, maxUrls: number): string[] {
  const trimmed = xmlBody.trim();
  if (!trimmed || trimmed.startsWith('<!DOCTYPE') || trimmed.startsWith('<html')) {
    return [];
  }

  const urls: string[] = [];
  const seen = new Set<string>();
  const locRegex = /<loc>\s*([^<\s]+)\s*<\/loc>/gi;

  for (const match of trimmed.matchAll(locRegex)) {
    if (urls.length >= maxUrls) break;
    const rawUrl = match[1].replace(/&amp;/g, '&').trim();
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      if (parsed.origin !== origin) continue;
      if (NON_DOC_ASSET_EXT_RE.test(parsed.pathname)) continue;
      const normalized = parsed.toString();
      if (!seen.has(normalized)) {
        seen.add(normalized);
        urls.push(normalized);
      }
    } catch {
      // Ignore malformed <loc> entries
    }
  }

  return urls;
}

/**
 * Fetches `${origin}/sitemap.xml` and returns same-origin candidate URLs up to maxUrls.
 */
export async function fetchSitemapSeedUrls(
  origin: string,
  fetchFn: FetchLike,
  timeoutMs: number,
  maxUrls: number,
): Promise<string[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(`${origin}/sitemap.xml`, { signal: controller.signal });
    if (!res.ok) return [];
    const body = await res.text();
    return parseSitemapUrls(body, origin, maxUrls);
  } catch {
    // Missing or unreachable sitemap.xml is non-fatal
    return [];
  } finally {
    clearTimeout(timer);
  }
}
