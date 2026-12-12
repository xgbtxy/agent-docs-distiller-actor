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

const MAIN_SELECTORS = ['main', '[role="main"]', 'article', '.markdown-body', '.docs-content'];
const CONTENT_SELECTOR = MAIN_SELECTORS.join(', ');
const HEADING_SELECTOR = 'h1, h2, h3, h4, h5, h6';

const BOILERPLATE_SELECTORS = [
  'script',
  'style',
  'noscript',
  'svg',
  'iframe',
  'nav',
  'footer',
  '[role="navigation"]',
  '[role="banner"]',
  '[role="contentinfo"]',
  '.cookie-banner',
  '#cookie-banner',
  '.sidebar',
].join(', ');

// Documentation themes often wrap the article title in a header. Keep just
// the heading markup, without adding header controls or links to the crawl.
function stripHeaders($: cheerio.CheerioAPI): void {
  $('header').each((_, el) => {
    const header = $(el);
    if (!header.parents(CONTENT_SELECTOR).length) {
      header.remove();
      return;
    }
    header.find('aside, form, button, [role="button"]').remove();
    header.find('a').each((_, link) => {
      $(link).replaceWith($(link).contents());
    });
    header.replaceWith(header.find(HEADING_SELECTOR));
  });
}

function createTurndown(): TurndownService {
  const td = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
  });
  td.remove(['script', 'style', 'noscript']);
  // Inline image bytes can consume the entire page budget. Keep the readable
  // label without touching ordinary images or data URI examples in code.
  td.addRule('embeddedImage', {
    filter: node => {
      if (node.nodeName !== 'IMG' && node.nodeName !== 'A') return false;
      const attribute = node.nodeName === 'IMG' ? 'src' : 'href';
      return /^\s*data:image\//i.test(node.getAttribute(attribute) ?? '');
    },
    replacement: (content, node) => {
      if (node.nodeName === 'A') return content;
      const alt = (node.getAttribute('alt') ?? '').replace(/\s+/g, ' ').trim();
      return td.escape(alt);
    },
  });
  td.addRule('documentationCode', {
    filter: node => node.nodeName === 'PRE' && node.firstChild?.nodeName === 'CODE',
    replacement: (_, node) => {
      const code = node.firstChild as HTMLElement;
      const language = code.getAttribute('class')?.match(/(?:^|\s)language-([^\s`]+)/)?.[1] ?? '';
      const text = (code.textContent ?? '').replace(/\n$/, '');
      // CommonMark accepts a closing fence indented by up to three spaces.
      let width = 3;
      for (const match of text.matchAll(/^ {0,3}(`{3,})/gm)) {
        width = Math.max(width, match[1].length + 1);
      }
      const fence = '`'.repeat(width);
      return '\n\n' + fence + language + '\n' + text + '\n' + fence + '\n\n';
    },
  });
  return td;
}

// A page can end in the middle of a code sample. Reserve room for its closing
// fence so the next page in the combined document is still read as prose.
function truncateMarkdown(markdown: string, limit: number): string {
  const marker = '...[truncated]';
  const notice = limit < marker.length ? '…' : marker;
  const budget = limit - notice.length - 2;
  if (budget <= 0) return notice;

  let end = budget;
  let open: { start: number; body: number; fence: string } | undefined;
  for (const line of markdown.matchAll(/^ {0,3}(`{3,})(.*)$/gm)) {
    if (line.index >= budget) break;
    const [full, fence, info] = line;
    if (!open && info.includes('`')) continue; // Inline code with a long delimiter
    if (open && (fence.length < open.fence.length || info.trim())) continue;
    if (line.index + full.length > budget) {
      end = line.index;
      break;
    }
    open = open ? undefined : { start: line.index, body: line.index + full.length + 1, fence };
  }

  let closing = '';
  if (open) {
    const cut = Math.min(end, budget - open.fence.length - 1);
    if (cut <= open.body) {
      end = open.start;
    } else {
      end = cut;
      closing = '\n' + open.fence;
    }
  }
  if (/[\uD800-\uDBFF]/.test(markdown.charAt(end - 1))) end--;
  const prefix = markdown.slice(0, end);
  const content = closing ? prefix + closing : prefix.trimEnd();
  return content ? content + '\n\n' + notice : notice;
}

function parseHttpUrl(rawHref: string | undefined, baseUrl: string): URL | null {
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
    return resolved;
  } catch {
    return null;
  }
}

function resolveHttpUrl(rawHref: string | undefined, baseUrl: string): URL | null {
  const resolved = parseHttpUrl(rawHref, baseUrl);
  if (!resolved) return null;
  resolved.hash = '';
  return resolved;
}

// A combined Markdown file has no single base URL. Rewrite only the rendered
// destinations after collecting crawl links, and keep section fragments intact.
function resolveMarkdownDestinations($: cheerio.CheerioAPI, root: cheerio.Cheerio<any>, base: string) {
  root.find('a[href], img[src]').each((_, el) => {
    const attr = el.tagName === 'img' ? 'src' : 'href';
    const value = $(el).attr(attr)?.trim();
    if (!value || /^[a-z][a-z\d+.-]*:/i.test(value)) return;
    const target = parseHttpUrl(value, base);
    if (target && !target.username && !target.password) $(el).attr(attr, target.href);
  });
}

// Traverse graph entries and embedded nodes in document order. Context
// definitions and typed literals describe values, not additional entities.
function collectNodeTypes(root: unknown, types: Set<string>): void {
  const pending = [root];
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== 'object') continue;
    if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i--) pending.push(value[i]);
      continue;
    }
    if ('@value' in value) continue;

    const node = value as Record<string, unknown>;
    const type = node['@type'];
    for (const name of Array.isArray(type) ? type : [type]) {
      if (typeof name === 'string' && name.trim()) types.add(name.trim());
    }
    for (const key of Object.keys(node).reverse()) {
      if (key !== '@context' && key !== '@type') pending.push(node[key]);
    }
  }
}

function extractJsonLdTypes($: cheerio.CheerioAPI): string[] {
  const types = new Set<string>();
  $('script[type]').each((_, el) => {
    const script = $(el);
    const mediaType = script.attr('type')?.split(';', 1)[0].trim().toLowerCase();
    if (mediaType !== 'application/ld+json') return;
    const raw = script.text().trim();
    if (!raw) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return; // Other scripts can still contain valid JSON-LD.
    }
    collectNodeTypes(parsed, types);
  });
  return [...types];
}

type Cell = { text: string };
type Grid = Cell[][];
type Examples = Map<object, cheerio.Cheerio<any>>;
const MAX_GROUP_CELLS = 250_000;

function span(value: string | undefined): number {
  const raw = value?.trim();
  if (!raw || !/^\d+$/.test(raw)) return 1;
  const count = Number(raw);
  return Number.isSafeInteger(count) ? count : 1;
}

function cellText(cell: cheerio.Cheerio<any>): string {
  // Read in document order without modifying the tree used for Markdown.
  const pending = cell.contents().toArray().reverse();
  let text = '';
  while (pending.length) {
    const node = pending.pop()!;
    if (node.type === 'text') text += node.data;
    else if (node.type === 'tag' && node.name === 'br') text += ' ';
    else if ('children' in node) {
      for (let i = node.children.length - 1; i >= 0; i--) pending.push(node.children[i]);
    }
  }
  return text.replace(/\s+/g, ' ').trim();
}

// Expand each row group independently. A shared Cell identifies one header
// spanning several rows, as distinct from two headers with the same label.
function expandGroup($: cheerio.CheerioAPI, group: cheerio.Cheerio<any>): Grid {
  const source = group.children('tr').toArray().map(tr =>
    $(tr).children('td, th').toArray().map(el => {
      const node = $(el);
      return {
        text: cellText(node),
        width: Math.min(1000, span(node.attr('colspan')) || 1),
        height: span(node.attr('rowspan')),
      };
    }),
  );
  // Preserve the cells as written if a malformed or oversized group cannot be
  // expanded. Other tables and the page's Markdown can still be delivered.
  const grid: Grid = source.map(() => []);
  let expanded = 0;
  for (const [y, row] of source.entries()) {
    let x = 0;
    for (const cell of row) {
      const { width } = cell;
      // rowspan="0" extends through the last row of the current group.
      const height = Math.min(source.length - y, cell.height || source.length);
      while (grid[y][x]) x++;
      expanded += width * height;
      if (expanded > MAX_GROUP_CELLS) return source;
      for (let r = y; r < y + height; r++) {
        for (let c = x; c < x + width; c++) {
          if (grid[r][c]) return source;
          grid[r][c] = cell;
        }
      }
      x += width;
    }
  }
  return grid;
}

function implicitHeader($: cheerio.CheerioAPI, row: cheerio.Cheerio<any>, allowUnscoped: boolean): boolean {
  const th = row.children('th');
  if (!th.length || th.is('[scope="row"], [scope="rowgroup"]')) return false;
  const scoped = th.is('[scope="col"], [scope="colgroup"]');
  if (!allowUnscoped && !scoped) return false;
  // A blank corner can precede a grouped or explicitly scoped column heading.
  const blanks = row.children('td');
  if (!blanks.length) return true;
  return (scoped || th.is('[colspan]')) && blanks.toArray().every(el => !$(el).text().trim());
}

function columnNames(head: Grid, width: number): string[] {
  const used = new Set<string>();
  const next = new Map<string, number>();
  const paths: string[][] = [];
  head.forEach((row, i) => {
    row.forEach((cell, col) => {
      if (!cell.text || cell === head[i - 1]?.[col]) return;
      (paths[col] ??= []).push(cell.text);
    });
  });
  return Array.from({ length: width }, (_, col) => {
    const base = paths[col]?.join(' / ') || 'column_' + (col + 1);
    let key = base;
    let n = next.get(base) ?? 2;
    while (used.has(key)) key = base + ' (' + n++ + ')';
    next.set(base, n);
    used.add(key);
    return key;
  });
}

function extractTablesFromRoot(
  $: cheerio.CheerioAPI, root: cheerio.Cheerio<any>, examples: Examples,
): ExtractedTable[] {
  const tables: ExtractedTable[] = [];
  root.find('table').each((_, tableEl) => {
    const example = examples.get(tableEl);
    const table = example ?? $(tableEl);
    if (example) $(tableEl).remove();
    const head: Grid = [];
    const data: Grid = [];
    table.children('thead').each((_, group) => {
      for (const row of expandGroup($, $(group))) head.push(row);
    });
    let infer = !head.length;
    let allowUnscoped = true;
    table.children('tbody').each((_, group) => {
      const body = $(group);
      const grid = expandGroup($, body);
      body.children('tr').each((i, tr) => {
        if (infer && implicitHeader($, $(tr), allowUnscoped)) {
          head.push(grid[i]);
          allowUnscoped = $(tr).children('th[colspan]').length > 0;
        } else {
          infer = false;
          if (grid[i].some(cell => cell.text)) data.push(grid[i]);
        }
      });
    });
    // Footer rows follow all body groups, even in older markup with an early tfoot.
    table.children('tfoot').each((_, group) => {
      for (const row of expandGroup($, $(group))) {
        if (row.some(cell => cell.text)) data.push(row);
      }
    });
    if (!head.length && !data.length) return;
    let width = 0;
    for (const row of [...head, ...data]) width = Math.max(width, row.length);
    const keys = columnNames(head, width);
    const rows = data.map(row => {
      const entries: [string, string][] = [];
      row.forEach((cell, i) => entries.push([keys[i], cell.text]));
      return Object.fromEntries(entries);
    });
    tables.push({ headers: head.length ? keys : [], rows });
  });
  return tables;
}

// Keep marked examples in document order for structured output only. Empty
// markers do not contribute text to root selection and never reach Turndown.
function markExamples($: cheerio.CheerioAPI, enabled: boolean): Examples {
  const examples: Examples = new Map();
  if (!enabled) return examples;
  $('aside').each((_, el) => {
    const aside = $(el);
    if (!aside.closest(CONTENT_SELECTOR).length || !/(?:^|[\s_-])example(?:$|[\s_-])/i.test(aside.attr('class') ?? '')) return;
    if (aside.parents('aside').length || aside.is('.sidebar, [role="complementary"]')) return;
    aside.find('table').each((__, t) => {
      const table = $(t);
      if (!table.find('th').length || table.parents('table').length || table.closest('aside')[0] !== el) return;
      const marker = $('<table></table>');
      aside.before(marker);
      examples.set(marker[0], table);
    });
  });
  return examples;
}

function extractCandidateSpecs($: cheerio.CheerioAPI, baseUrl: string): string[] {
  const candidates = new Set<string>();
  $('link[href], a[href]').each((_, el) => {
    const href = $(el).attr('href');
    const resolved = resolveHttpUrl(href, baseUrl);
    if (!resolved) return;
    const lower = resolved.pathname.toLowerCase();
    if (
      lower.endsWith('/llms.txt') ||
      lower.endsWith('/llms-full.txt') ||
      lower.endsWith('/openapi.json') ||
      lower.endsWith('/swagger.json') ||
      lower.includes('openapi') && lower.endsWith('.json')
    ) {
      candidates.add(resolved.href);
    }
  });
  return [...candidates];
}

/**
 * Distills raw HTML into clean LLM-ready Markdown, headings, tables, links, and metadata.
 */
export function distillHtml(html: string, pageUrl: string, options: DistillOptions): DistillResult {
  const $ = cheerio.load(html);
  const pageOrigin = new URL(pageUrl).origin;
  const documentBase = resolveHttpUrl($('base[href]').first().attr('href'), pageUrl)?.href ?? pageUrl;

  const metadataTitle =
    $('title').first().text().trim() ||
    $('meta[property="og:title"]').attr('content')?.trim();

  const description =
    $('meta[name="description"]').attr('content')?.trim() ||
    $('meta[property="og:description"]').attr('content')?.trim() ||
    '';

  const jsonLdTypes = extractJsonLdTypes($);
  const candidateSpecUrls = extractCandidateSpecs($, documentBase);

  // Strip boilerplate elements before selecting main content
  $(BOILERPLATE_SELECTORS).remove();
  stripHeaders($);
  const examples = markExamples($, options.extractTables);
  $('aside').remove();

  let $root: cheerio.Cheerio<any> = $('body');
  for (const sel of MAIN_SELECTORS) {
    const matches = $(sel);
    if (sel === 'article' && matches.length > 1) {
      // Move the outer articles together so nested content appears only once.
      // Keeping the original DOM nodes also preserves example table markers.
      const articles = matches.not('article article');
      if (articles.length > 1 && articles.text().trim()) {
        $root = $('<div></div>').append(articles);
        break;
      }
    }
    const match = matches.first();
    if (match.length > 0 && match.text().trim().length > 0) {
      $root = match;
      break;
    }
  }

  const headings: HeadingItem[] = [];
  $root.find(HEADING_SELECTOR).each((_, el) => {
    const tag = el.tagName.toLowerCase();
    const level = Number(tag.slice(1));
    const text = $(el).text().replace(/\s+/g, ' ').trim();
    if (text) {
      headings.push({ level, text });
    }
  });

  const tables = options.extractTables ? extractTablesFromRoot($, $root, examples) : [];

  const allLinks = new Set<string>();
  const sameOriginDocLinks = new Set<string>();
  const NON_HTML_EXT_RE = /\.(json|ya?ml|txt|xml|pdf|zip|tar|gz|png|jpe?g|gif|webp|svg|ico|css|js)$/i;
  $root.find('a[href]').each((_, el) => {
    const resolved = resolveHttpUrl($(el).attr('href'), documentBase);
    if (!resolved) return;
    allLinks.add(resolved.href);
    if (
      resolved.origin === pageOrigin &&
      resolved.href !== pageUrl &&
      !NON_HTML_EXT_RE.test(resolved.pathname)
    ) {
      sameOriginDocLinks.add(resolved.href);
    }
  });

  resolveMarkdownDestinations($, $root, documentBase);
  const turndown = createTurndown();
  const rootHtml = $root.html() ?? '';
  const fullMarkdown = turndown.turndown(rootHtml).trim();

  const truncated = options.maxMarkdownChars > 0 && fullMarkdown.length > options.maxMarkdownChars;
  const markdown = truncated ? truncateMarkdown(fullMarkdown, options.maxMarkdownChars) : fullMarkdown;

  const estimatedTokens = Math.ceil(markdown.length / 4);

  return {
    title: metadataTitle?.replace(/\s+/g, ' ') || headings.find(h => h.level === 1)?.text || pageUrl,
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
