import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { discoverSpecsForOrigin, fetchSitemapSeedUrls, parseSitemapUrls, type FetchLike } from '../src/discovery.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const llmsTxt = readFileSync(resolve(__dirname, '../fixtures/llms.txt'), 'utf-8');
const openApiJson = readFileSync(resolve(__dirname, '../fixtures/openapi.json'), 'utf-8');
const sitemapXml = readFileSync(resolve(__dirname, '../fixtures/sitemap.xml'), 'utf-8');

describe('discoverSpecsForOrigin', () => {
  it.each(['llms.txt', 'llms-full.txt'])('counts relative file links in %s without following them', async (name) => {
    const origin = 'https://index.example.test';
    const target = origin + '/guides/' + name;
    const body = [
      '# Handbook', '', 'Base URL: https://index.example.test/books', '',
      '## Setup',
      '- [Start](start.md)',
      '- [Troubleshooting](./help.md?lang=en#faq)',
      '- [Glossary](../terms.md)',
      '- [Appendix](/appendix.md)',
      '## More',
      '- [Other](https://other.example.test/guide.md)',
    ].join('\n');
    const requests: string[] = [];
    const fetchFn: FetchLike = async url => {
      requests.push(url);
      return { ok: url === target, status: url === target ? 200 : 404, text: async () => body };
    };

    const specs = await discoverSpecsForOrigin(origin, [target], fetchFn, 1000);
    expect(specs).toMatchObject([{
      url: target, type: name, linkCount: 5, summary: 'Found 5 markdown links across 2 sections',
    }]);
    expect(requests).toHaveLength(5);
    expect(requests).not.toContain(origin + '/books/start.md');
  });

  it('counts document links without a base declaration and excludes non-document examples', async () => {
    const origin = 'https://index.example.test';
    const body = [
      '# Read me', '## Files',
      '- [Guide](guide.md "Start here")',
      '- [Notes](<release notes.md>)',
      '![Figure](figure.png)',
      '[Contents](#files)',
      '[Help](mailto:help@example.test)',
      '```md', '- [Example](sample.md)', '```',
    ].join('\n');
    const fetchFn: FetchLike = async url => {
      const ok = url === origin + '/llms.txt';
      return { ok, status: ok ? 200 : 404, text: async () => body };
    };

    const specs = await discoverSpecsForOrigin(origin, [], fetchFn, 1000);
    expect(specs).toMatchObject([{ linkCount: 2, summary: 'Found 2 markdown links across 1 section' }]);
  });

  it.each([
    ['ordinary link', '[Read](read.md)', 1],
    ['literal example', '`[Read](read.md)`', 0],
    ['real link and example', '[Read](read.md) or `[Copy](copy.md)`', 1],
    ['shorter run inside code', '``a ` [Copy](copy.md) ` b`` [Read](read.md)', 1],
    ['longer run inside code', 'See `a `` [Copy](copy.md) b`', 0],
    ['three ticks on one line', '```[Copy](copy.md)``` [Read](read.md)', 1],
    ['unclosed delimiter', 'Example ` [Read](read.md)', 1],
    ['unmatched then paired runs', '`` [Read](read.md) `[Copy](copy.md)`', 1],
    ['escaped opening tick', '\\`[Read](read.md)`', 1],
    ['code in link label', '[`read`](read.md) and [use `[Copy](copy.md)`](use.md)', 2],
    ['soft break in a span', 'Try `one\n[Copy](copy.md)\ntwo` [Read](read.md)', 1],
    ['separate list items', '- A ` [Read](read.md)\n- B [More](more.md) `', 2],
  ] as const)('distinguishes links from code in both indexes: %s', async (_, sample, expected) => {
    const origin = 'https://library.example.test';
    const body = '# Library\n\n## Guides\n\n' + sample;
    const fetchFn: FetchLike = async url => {
      const ok = url === origin + '/llms.txt' || url === origin + '/llms-full.txt';
      return { ok, status: ok ? 200 : 404, text: async () => ok ? body : '' };
    };

    const specs = await discoverSpecsForOrigin(origin, [], fetchFn, 1000);
    expect(specs.map(spec => spec.linkCount)).toEqual([expected, expected]);
    for (const spec of specs) {
      expect(spec.summary).toBe(`Found ${expected} markdown ${expected === 1 ? 'link' : 'links'} across 1 section`);
    }
  });

  it('discovers and parses llms.txt and OpenAPI JSON while ignoring 404s and HTML fallbacks', async () => {
    const mockFetch: FetchLike = async (url) => {
      if (url === 'https://docs.acme-agent.test/llms.txt') {
        return { ok: true, status: 200, text: async () => llmsTxt };
      }
      if (url === 'https://docs.acme-agent.test/llms-full.txt') {
        // Simulate SPA returning HTML 200 instead of plain text
        return { ok: true, status: 200, text: async () => '<!DOCTYPE html><html></html>' };
      }
      if (url === 'https://docs.acme-agent.test/openapi.json') {
        return { ok: true, status: 200, text: async () => openApiJson };
      }
      return { ok: false, status: 404, text: async () => 'Not Found' };
    };

    const specs = await discoverSpecsForOrigin(
      'https://docs.acme-agent.test',
      ['https://docs.acme-agent.test/openapi.json'],
      mockFetch,
      5000,
    );

    expect(specs).toHaveLength(2);
    expect(specs[0]).toMatchObject({
      type: 'llms.txt',
      url: 'https://docs.acme-agent.test/llms.txt',
      title: 'Acme Agent Docs',
      linkCount: 3,
    });
    expect(specs[1]).toMatchObject({
      type: 'openapi',
      url: 'https://docs.acme-agent.test/openapi.json',
      title: 'Acme Agent API',
      specVersion: '3.1.0',
      endpointCount: 2,
    });
  });

  it('reads equivalent plain and CDATA locations and decodes only ordinary XML text', () => {
    const origin = 'https://guide.example.test';
    const xml = `<urlset>
      <url><loc>${origin}/search?a=1&amp;b=2</loc></url>
      <url><loc><![CDATA[${origin}/search?a=1&b=2]]></loc></url>
      <url><loc><![CDATA[${origin}/search?a=1&amp;b=2]]></loc></url>
      <url><loc>${origin}/search?a=1&amp;amp;b=2</loc></url>
      <url><loc>${origin}/parts?x=1&#38;y=2<![CDATA[&z=3]]></loc></url>
    </urlset>`;
    expect(parseSitemapUrls(xml, origin, 10)).toEqual([
      origin + '/search?a=1&b=2',
      origin + '/search?a=1&amp;b=2',
      origin + '/parts?x=1&y=2&z=3',
    ]);
  });

  it('applies the existing filters and limit to distinct CDATA URLs in document order', () => {
    const origin = 'https://guide.example.test';
    const xml = `<urlset>
      <url><loc><![CDATA[https://other.example.test/page]]></loc></url>
      <url><loc><![CDATA[${origin}/diagram.png]]></loc></url>
      <url><loc>  <![CDATA[ ${origin}/start ]]>  </loc></url>
      <url><loc>${origin}/start</loc></url>
      <url><loc><![CDATA[${origin}/next]]></loc></url>
      <url><loc>${origin}/last</loc></url>
    </urlset>`;
    expect(parseSitemapUrls(xml, origin, 0)).toEqual([]);
    expect(parseSitemapUrls(xml, origin, 2)).toEqual([origin + '/start', origin + '/next']);
    expect(parseSitemapUrls(xml, origin, 3)).toEqual([origin + '/start', origin + '/next', origin + '/last']);
  });

  it('deduplicates sitemap fragments before the URL limit and preserves distinct queries', () => {
    const origin = 'https://guide.example.test';
    const xml = `<urlset>
      <url><loc>https://other.example.test/help#intro</loc></url>
      <url><loc>${origin}/guide#one</loc></url>
      <url><loc><![CDATA[${origin}/guide#two]]></loc></url>
      <url><loc>${origin}/guide#</loc></url>
      <url><loc>${origin}/guide</loc></url>
      <url><loc>${origin}/help</loc></url>
      <url><loc>${origin}/guide?version=1#start</loc></url>
      <url><loc>${origin}/guide?version=1#end</loc></url>
      <url><loc>${origin}/guide?version=2%23beta#start</loc></url>
    </urlset>`;
    const pages = [`${origin}/guide`, `${origin}/help`];
    expect(parseSitemapUrls(xml, origin, 2)).toEqual(pages);
    expect(parseSitemapUrls(xml, origin, 10)).toEqual([
      ...pages,
      `${origin}/guide?version=1`,
      `${origin}/guide?version=2%23beta`,
    ]);
  });

  it('parses same-origin doc URLs from sitemap.xml while filtering cross-origin and asset URLs', async () => {
    const parsed = parseSitemapUrls(sitemapXml, 'https://docs.acme-agent.test', 10);
    expect(parsed).toEqual([
      'https://docs.acme-agent.test/docs/api',
      'https://docs.acme-agent.test/docs/auth',
    ]);

    const limited = parseSitemapUrls(sitemapXml, 'https://docs.acme-agent.test', 1);
    expect(limited).toEqual(['https://docs.acme-agent.test/docs/api']);

    const mockFetch: FetchLike = async (url) => {
      if (url === 'https://docs.acme-agent.test/sitemap.xml') {
        return { ok: true, status: 200, text: async () => sitemapXml };
      }
      return { ok: false, status: 404, text: async () => 'Not Found' };
    };

    const fetched = await fetchSitemapSeedUrls('https://docs.acme-agent.test', mockFetch, 5000, 10);
    expect(fetched).toEqual([
      'https://docs.acme-agent.test/docs/api',
      'https://docs.acme-agent.test/docs/auth',
    ]);
  });
});
