import { safeFetch, ssrfViolation, type SafeFetchLike, type UrlGuard } from './ssrf.js';
import type { DiscoveredSpec, SpecType } from './types.js';

export type FetchLike = SafeFetchLike;

const DEFAULT_PROBE_PATHS: Array<{ path: string; type: SpecType }> = [
  { path: '/llms.txt', type: 'llms.txt' },
  { path: '/llms-full.txt', type: 'llms-full.txt' },
  { path: '/openapi.json', type: 'openapi' },
  { path: '/swagger.json', type: 'openapi' },
];

function inferSpecType(url: string): SpecType {
  const lower = url.split(/[?#]/, 1)[0].toLowerCase();
  if (lower.endsWith('llms-full.txt')) return 'llms-full.txt';
  if (lower.endsWith('llms.txt')) return 'llms.txt';
  return 'openapi';
}

// Count file references in the index itself. Resolving a relative destination
// for its scheme does not require fetching it or changing the document URL.
function countDocumentLinks(lines: string[], url: string): number {
  const link = /(?<![!\\])\[[^\]]+\]\(\s*(?:<([^<>]+)>|([^\s)]+))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
  let count = 0;
  let fence = '';
  for (const line of lines) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1].startsWith(fence) && !marker[2].trim()) fence = '';
      continue;
    }
    if (fence) continue;
    for (const match of line.matchAll(link)) {
      const destination = (match[1] ?? match[2]).trim();
      if (!destination || destination.startsWith('#')) continue;
      try {
        const { protocol } = new URL(destination, url);
        if (protocol === 'http:' || protocol === 'https:') count++;
      } catch {
        // A malformed entry should not discard the rest of the index.
      }
    }
  }
  return count;
}

function parseLlmsTxt(url: string, type: 'llms.txt' | 'llms-full.txt', body: string): DiscoveredSpec | null {
  const trimmed = body.trim();
  // Some sites return their HTML shell with HTTP 200 for missing text files.
  if (!trimmed || /^<(?:!doctype|html)(?:[\s/>]|$)/i.test(trimmed)) {
    return null;
  }

  const lines = trimmed.split(/\r?\n/);
  const h1 = lines.find((l) => l.startsWith('# '))?.slice(2).trim();
  const linkCount = countDocumentLinks(lines, url);
  const sectionCount = lines.filter((l) => l.startsWith('## ')).length;
  const links = linkCount === 1 ? 'link' : 'links';
  const sections = sectionCount === 1 ? 'section' : 'sections';

  return {
    type,
    url,
    title: h1 || type,
    linkCount,
    summary: `Found ${linkCount} markdown ${links} across ${sectionCount} ${sections}`,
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
  guard: UrlGuard = ssrfViolation,
  attempted: Set<string> = new Set(),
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
      // Later pages may add new references, but even missing files should only be tried once.
      if (attempted.has(targetUrl)) return;
      attempted.add(targetUrl);
      try {
        const res = await safeFetch(targetUrl, fetchFn, timeoutMs, guard);
        if (!res.ok) return;
        const spec =
          type === 'openapi'
            ? parseOpenApiJson(targetUrl, res.body)
            : parseLlmsTxt(targetUrl, type, res.body);
        if (spec) {
          discovered.push(spec);
        }
      } catch {
        // Probe failures or SSRF-blocked external references are skipped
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
  guard: UrlGuard = ssrfViolation,
): Promise<string[]> {
  try {
    const res = await safeFetch(`${origin}/sitemap.xml`, fetchFn, timeoutMs, guard);
    if (!res.ok) return [];
    return parseSitemapUrls(res.body, origin, maxUrls);
  } catch {
    // Missing, unreachable, or SSRF-blocked sitemap.xml is non-fatal
    return [];
  }
}
