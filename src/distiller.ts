import * as cheerio from 'cheerio';
import TurndownService from 'turndown';
import type { ExtractedTable, HeadingItem } from './types.js';

export interface DistillOptions {
  extractTables: boolean;
  includeLinks: boolean;
  maxMarkdownChars: number;
}

export interface DistillResult {
  title: string;
  description: string;
  markdown: string;
  estimatedTokens: number;
  truncated: boolean;
  headings: HeadingItem[];
  tables: ExtractedTable[];
  links: string[];
  sameOriginDocLinks: string[];
  jsonLdTypes: string[];
  candidateSpecUrls: string[];
}

const BOILERPLATE_SELECTORS = [
  'script',
  'style',
  'noscript',
  'svg',
  'iframe',
  'nav',
  'footer',
  'aside',
  'header',
  '[role="navigation"]',
  '[role="banner"]',
  '[role="contentinfo"]',
  '.cookie-banner',
  '#cookie-banner',
  '.sidebar',
].join(', ');

function createTurndown(): TurndownService {
  const td = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
  });
  td.remove(['script', 'style', 'noscript']);
  return td;
}

function resolveHttpUrl(rawHref: string | undefined, baseUrl: string): string | null {
  if (!rawHref) return null;
  const trimmed = rawHref.trim();
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('mailto:') || trimmed.startsWith('javascript:')) {
    return null;
  }
  try {
    const resolved = new URL(trimmed, baseUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
      return null;
    }
    resolved.hash = '';
    return resolved.toString();
  } catch {
    return null;
  }
}

function extractJsonLdTypes($: cheerio.CheerioAPI): string[] {
  const types = new Set<string>();
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).text().trim();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as unknown;
      const items = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of items) {
        if (item && typeof item === 'object' && '@type' in item) {
          const t = (item as Record<string, unknown>)['@type'];
          if (typeof t === 'string') types.add(t);
          else if (Array.isArray(t)) {
            for (const sub of t) {
              if (typeof sub === 'string') types.add(sub);
            }
          }
        }
      }
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  });
  return [...types];
}

function extractTablesFromRoot($: cheerio.CheerioAPI, root: cheerio.Cheerio<any>): ExtractedTable[] {
  const tables: ExtractedTable[] = [];
  root.find('table').each((_, tableEl) => {
    const $table = $(tableEl);
    const headers: string[] = [];

    // The HTML parser inserts a tbody even when the source omits it.
    let bodyRows = $table.children('tbody').children('tr');
    let headerCells = $table.children('thead').children('tr').first().children('th, td');
    if (!headerCells.length) {
      const firstCells = bodyRows.first().children('th, td');
      if (firstCells.length && !firstCells.is('td, [scope="row"], [scope="rowgroup"]')) {
        headerCells = firstCells;
        bodyRows = bodyRows.slice(1);
      }
    }
    headerCells.each((__, cell) => {
      headers.push($(cell).text().replace(/\s+/g, ' ').trim());
    });

    const rows: Record<string, string>[] = [];
    bodyRows.each((__, trEl) => {
      const cells: string[] = [];
      $(trEl).children('td, th').each((___, cell) => {
        cells.push($(cell).text().replace(/\s+/g, ' ').trim());
      });
      if (cells.length === 0 || cells.every((c) => c === '')) return;

      const rowObj: Record<string, string> = {};
      for (let i = 0; i < cells.length; i++) {
        const key = headers[i] || `column_${i + 1}`;
        rowObj[key] = cells[i] ?? '';
      }
      rows.push(rowObj);
    });

    if (headers.length > 0 || rows.length > 0) {
      tables.push({ headers, rows });
    }
  });
  return tables;
}

function extractCandidateSpecs($: cheerio.CheerioAPI, baseUrl: string): string[] {
  const candidates = new Set<string>();
  $('link[href], a[href]').each((_, el) => {
    const href = $(el).attr('href');
    const resolved = resolveHttpUrl(href, baseUrl);
    if (!resolved) return;
    const lower = resolved.toLowerCase();
    if (
      lower.endsWith('/llms.txt') ||
      lower.endsWith('/llms-full.txt') ||
      lower.endsWith('/openapi.json') ||
      lower.endsWith('/swagger.json') ||
      lower.includes('openapi') && lower.endsWith('.json')
    ) {
      candidates.add(resolved);
    }
  });
  return [...candidates];
}

/**
 * Distills raw HTML into clean LLM-ready Markdown, headings, tables, links, and metadata.
 */
export function distillHtml(html: string, pageUrl: string, options: DistillOptions): DistillResult {
  const $ = cheerio.load(html);
  const baseOrigin = new URL(pageUrl).origin;

  const rawTitle =
    $('title').first().text().trim() ||
    $('meta[property="og:title"]').attr('content')?.trim() ||
    $('h1').first().text().trim() ||
    pageUrl;

  const description =
    $('meta[name="description"]').attr('content')?.trim() ||
    $('meta[property="og:description"]').attr('content')?.trim() ||
    '';

  const jsonLdTypes = extractJsonLdTypes($);
  const candidateSpecUrls = extractCandidateSpecs($, pageUrl);

  // Strip boilerplate elements before selecting main content
  $(BOILERPLATE_SELECTORS).remove();

  const mainSelectors = ['main', 'article', '[role="main"]', '.markdown-body', '.docs-content', 'body'];
  let $root: cheerio.Cheerio<any> = $('body');
  for (const sel of mainSelectors) {
    const match = $(sel).first();
    if (match.length > 0 && match.text().trim().length > 0) {
      $root = match;
      break;
    }
  }

  const headings: HeadingItem[] = [];
  $root.find('h1, h2, h3, h4').each((_, el) => {
    const tag = el.tagName.toLowerCase();
    const level = Number(tag.slice(1));
    const text = $(el).text().replace(/\s+/g, ' ').trim();
    if (text) {
      headings.push({ level, text });
    }
  });

  const tables = options.extractTables ? extractTablesFromRoot($, $root) : [];

  const allLinks = new Set<string>();
  const sameOriginDocLinks = new Set<string>();
  const NON_HTML_EXT_RE = /\.(json|ya?ml|txt|xml|pdf|zip|tar|gz|png|jpe?g|gif|webp|svg|ico|css|js)$/i;
  $root.find('a[href]').each((_, el) => {
    const resolved = resolveHttpUrl($(el).attr('href'), pageUrl);
    if (!resolved) return;
    allLinks.add(resolved);
    const parsed = new URL(resolved);
    if (
      parsed.origin === baseOrigin &&
      resolved !== pageUrl &&
      !NON_HTML_EXT_RE.test(parsed.pathname)
    ) {
      sameOriginDocLinks.add(resolved);
    }
  });

  const turndown = createTurndown();
  const rootHtml = $root.html() ?? '';
  let markdown = turndown
    .turndown(rootHtml)
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  let truncated = false;
  if (options.maxMarkdownChars > 0 && markdown.length > options.maxMarkdownChars) {
    markdown = `${markdown.slice(0, options.maxMarkdownChars)}\n\n...[truncated]`;
    truncated = true;
  }

  const estimatedTokens = Math.ceil(markdown.length / 4);

  return {
    title: rawTitle.replace(/\s+/g, ' ').trim(),
    description,
    markdown,
    estimatedTokens,
    truncated,
    headings,
    tables,
    links: options.includeLinks ? [...allLinks] : [],
    sameOriginDocLinks: [...sameOriginDocLinks],
    jsonLdTypes,
    candidateSpecUrls,
  };
}
