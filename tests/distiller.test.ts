import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { distillHtml } from '../src/distiller.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const sampleHtml = readFileSync(resolve(__dirname, '../fixtures/sample-docs.html'), 'utf-8');

describe('distillHtml', () => {
  it('strips nav/footer boilerplate and extracts clean Markdown, headings, tables, and JSON-LD', () => {
    const result = distillHtml(sampleHtml, 'https://docs.acme-agent.test/docs/api', {
      extractTables: true,
      includeLinks: true,
      maxMarkdownChars: 50000,
    });

    expect(result.title).toBe('Acme Agent API - Developer Docs');
    expect(result.description).toBe('Fast REST and MCP endpoints for autonomous AI agents.');
    expect(result.jsonLdTypes).toEqual(['TechArticle']);

    // Boilerplate stripped
    expect(result.markdown).not.toContain('Copyright 2026 Acme Inc.');
    expect(result.markdown).not.toContain('[Pricing](/pricing)');
    expect(result.markdown).not.toContain('[Blog](/blog)');

    // Main content preserved as Markdown
    expect(result.markdown).toContain('# Acme Agent API');
    expect(result.markdown).toContain('## Authentication');
    expect(result.markdown).toContain('curl -X GET https://docs.acme-agent.test/v1/status');
    expect(result.truncated).toBe(false);
    expect(result.estimatedTokens).toBeGreaterThan(20);

    // Headings outline
    expect(result.headings).toEqual([
      { level: 1, text: 'Acme Agent API' },
      { level: 2, text: 'Authentication' },
      { level: 2, text: 'Rate Limits & Pricing' },
    ]);

    // Structured table extraction
    expect(result.tables).toHaveLength(1);
    expect(result.tables[0]).toEqual({
      headers: ['Plan', 'RequestsPerMin', 'PriceUsd'],
      rows: [
        { Plan: 'Free', RequestsPerMin: '60', PriceUsd: '0.00' },
        { Plan: 'x402-PayPerCall', RequestsPerMin: '600', PriceUsd: '0.005' },
      ],
    });

    // Links and candidate specs
    expect(result.sameOriginDocLinks).toContain('https://docs.acme-agent.test/docs/auth');
    expect(result.candidateSpecUrls).toContain('https://docs.acme-agent.test/openapi.json');
    expect(result.candidateSpecUrls).toContain('https://docs.acme-agent.test/llms.txt');
  });

  it.each([
    ['implicit tbody', '<tr><th>Option</th><th>Default</th></tr><tr><td>limit</td><td>10</td></tr>'],
    ['explicit tbody', '<tbody><tr><th>Option</th><th>Default</th></tr></tbody><tbody><tr><td>limit</td><td>10</td></tr></tbody>'],
  ])('excludes the column header from data rows with %s and no thead', (_, content) => {
    const { tables } = distillHtml(`<table>${content}</table>`, 'https://docs.example.test/options', {
      extractTables: true,
      includeLinks: false,
      maxMarkdownChars: 50000,
    });

    expect(tables).toEqual([{
      headers: ['Option', 'Default'],
      rows: [{ Option: 'limit', Default: '10' }],
    }]);
  });

  it('keeps row labels as data when the table has no column headers', () => {
    const html = `<table>
      <tr><th scope="row">limit</th><td>10</td></tr>
      <tr><th scope="row">offset</th><td>0</td></tr>
    </table>`;
    const { tables } = distillHtml(html, 'https://docs.example.test/options', {
      extractTables: true,
      includeLinks: false,
      maxMarkdownChars: 50000,
    });

    expect(tables).toEqual([{
      headers: [],
      rows: [{ column_1: 'limit', column_2: '10' }, { column_1: 'offset', column_2: '0' }],
    }]);
  });

  it('truncates markdown when maxMarkdownChars is exceeded', () => {
    const result = distillHtml(sampleHtml, 'https://docs.acme-agent.test/docs/api', {
      extractTables: false,
      includeLinks: false,
      maxMarkdownChars: 40,
    });

    expect(result.truncated).toBe(true);
    expect(result.markdown.endsWith('...[truncated]')).toBe(true);
    expect(result.tables).toEqual([]);
    expect(result.links).toEqual([]);
  });
});
