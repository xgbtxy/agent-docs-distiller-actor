import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { distillHtml } from '../src/distiller.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const sampleHtml = readFileSync(resolve(__dirname, '../fixtures/sample-docs.html'), 'utf-8');

describe('structured tables', () => {
  function distill(content: string, extractTables = true) {
    return distillHtml(`<main><h1>Schedule</h1>${content}</main>`, 'https://docs.example.test/schedule', {
      extractTables,
      includeLinks: true,
      maxMarkdownChars: 50000,
    });
  }

  it('separates text across explicit line breaks in table headers and values', () => {
    const html = `<table>
      <tr><th>Item</th><th>Pack<br>sizes</th></tr>
      <tr><td><strong>R</strong>42</td><td><a href="/sizes">10<br><em>25</em></a></td></tr>
      <tr><td>S<wbr>14</td><td> 5 <BR/> <br> 20 </td></tr>
    </table>`;
    const result = distill(html);
    expect(result.tables).toEqual([{
      headers: ['Item', 'Pack sizes'],
      rows: [
        { Item: 'R42', 'Pack sizes': '10 25' },
        { Item: 'S14', 'Pack sizes': '5 20' },
      ],
    }]);
    expect(result.markdown).toBe(distill(html, false).markdown);
  });

  it('joins grouped column labels without repeating row-spanning labels', () => {
    const { tables } = distill(`<table>
      <thead>
        <tr><th rowspan="2">Room</th><th colspan="2">Open</th></tr>
        <tr><th>Mon</th><th>Tue</th></tr>
      </thead>
      <tbody>
        <tr><th rowspan="2" scope="rowgroup">Studio</th><td>9</td><td>11</td></tr>
        <tr><td colspan="2">Closed</td></tr>
      </tbody>
    </table>`);
    expect(tables).toEqual([{
      headers: ['Room', 'Open / Mon', 'Open / Tue'],
      rows: [
        { Room: 'Studio', 'Open / Mon': '9', 'Open / Tue': '11' },
        { Room: 'Studio', 'Open / Mon': 'Closed', 'Open / Tue': 'Closed' },
      ],
    }]);
  });

  it('infers grouped headers with an empty corner and keeps row labels as data', () => {
    const { tables } = distill(`<table>
      <tr><td rowspan="2"></td><th colspan="2" scope="colgroup">Seats</th></tr>
      <tr><th>Open</th><th>Total</th></tr>
      <tr><th scope="row">Patio</th><td>2</td><td>6</td></tr>
    </table>`);
    expect(tables[0]).toEqual({
      headers: ['column_1', 'Seats / Open', 'Seats / Total'],
      rows: [{ column_1: 'Patio', 'Seats / Open': '2', 'Seats / Total': '6' }],
    });
  });

  it('limits a zero rowspan to its own row group', () => {
    const { tables } = distill(`<table>
      <tbody>
        <tr><td rowspan="0">East</td><td>9</td></tr>
        <tr><td>10</td></tr>
      </tbody>
      <tbody><tr><td>West</td><td>12</td></tr></tbody>
    </table>`);
    expect(tables[0]).toEqual({
      headers: [],
      rows: [
        { column_1: 'East', column_2: '9' },
        { column_1: 'East', column_2: '10' },
        { column_1: 'West', column_2: '12' },
      ],
    });
  });

  it('appends footer totals after all body groups even when the footer comes first', () => {
    const html = `<table>
      <thead><tr><th>Team</th><th>Shift</th><th>Hours</th></tr></thead>
      <tfoot><tr><th scope="row" colspan="2">Total</th><td>7</td></tr></tfoot>
      <tbody><tr><td>Blue</td><td>Morning</td><td>3</td></tr></tbody>
      <tbody><tr><td>Red</td><td>Evening</td><td>4</td></tr></tbody>
    </table>`;
    const result = distill(html);
    expect(result.tables).toEqual([{
      headers: ['Team', 'Shift', 'Hours'],
      rows: [
        { Team: 'Blue', Shift: 'Morning', Hours: '3' },
        { Team: 'Red', Shift: 'Evening', Hours: '4' },
        { Team: 'Total', Shift: 'Total', Hours: '7' },
      ],
    }]);
    expect(distill(html, false)).toEqual({ ...result, tables: [] });
  });

  it('keeps body and footer row spans independent and skips empty footer rows', () => {
    const { tables } = distill(`<table>
      <tbody><tr><td rowspan="0">Week</td><td>5</td></tr></tbody>
      <tfoot>
        <tr><th rowspan="2" scope="rowgroup">Summary</th><td>5 days</td></tr>
        <tr><td>40 hours</td></tr>
        <tr><td colspan="2"> </td></tr>
      </tfoot>
    </table>`);
    expect(tables[0]).toEqual({
      headers: [],
      rows: [
        { column_1: 'Week', column_2: '5' },
        { column_1: 'Summary', column_2: '5 days' },
        { column_1: 'Summary', column_2: '40 hours' },
      ],
    });
  });

  it('treats a footer made of header cells as data without inferring column names', () => {
    const { tables } = distill('<table><tfoot><tr><th>Total</th><th>0</th></tr></tfoot></table>');
    expect(tables).toEqual([{ headers: [], rows: [{ column_1: 'Total', column_2: '0' }] }]);
  });

  it('keeps every value when header names collide with generated labels', () => {
    const { tables } = distill(`<table>
      <tr><th>Day</th><th>Day (2)</th><th>Day</th><th></th><th>column_4</th></tr>
      <tr><td>A</td><td>B</td><td>C</td><td>D</td><td>E</td></tr>
    </table>`);
    expect(tables[0].headers).toEqual(['Day', 'Day (2)', 'Day (3)', 'column_4', 'column_4 (2)']);
    expect(Object.values(tables[0].rows[0])).toEqual(['A', 'B', 'C', 'D', 'E']);
  });

  it('keeps marked examples in table order without changing Markdown, headings or links', () => {
    const table = (label: string) => `<table><tr><th>Day</th></tr><tr><td>${label}</td></tr></table>`;
    const content = `${table('First')}
      <aside class="example"><h2>Extra</h2><a href="/extra">Notes</a>${table('Middle')}</aside>
      <aside>${table('Ad')}</aside>
      <aside class="example" role="complementary">${table('Side')}</aside>
      <aside class="sidebar">${table('Menu')}</aside>
      ${table('Last')}`;
    const result = distill(content);
    expect(result.tables.map(t => t.rows[0].Day)).toEqual(['First', 'Middle', 'Last']);
    expect(result.markdown).not.toContain('Middle');
    expect(result.headings).toEqual([{ level: 1, text: 'Schedule' }]);
    expect(result.links).toEqual([]);
    expect(distill(content, false)).toEqual({ ...result, tables: [] });
  });

  it('preserves source cells for an overlapping span and continues with later tables', () => {
    const { tables } = distill(`<table>
      <tr><td>A</td><td rowspan="2">B</td></tr>
      <tr><td colspan="2">C</td></tr>
    </table><table><tr><td>Next</td></tr></table>`);
    expect(tables).toEqual([
      { headers: [], rows: [{ column_1: 'A', column_2: 'B' }, { column_1: 'C' }] },
      { headers: [], rows: [{ column_1: 'Next' }] },
    ]);
  });

  it('retains raw rows when expanding spans would exceed the row group budget', () => {
    const { tables } = distill(`<table>
      <tr><td rowspan="0" colspan="1000">All</td></tr>
      ${'<tr><td>One</td></tr>'.repeat(250)}
    </table>`);
    expect(tables[0].rows).toHaveLength(251);
    expect(tables[0].rows[0]).toEqual({ column_1: 'All' });
    expect(tables[0].rows[250]).toEqual({ column_1: 'One' });
  });
});

describe('embedded image data in Markdown', () => {
  function render(html: string) {
    return distillHtml('<main>' + html + '</main>', 'https://notes.example.test/', {
      extractTables: false, includeLinks: true, maxMarkdownChars: 160,
    });
  }

  it('keeps the description and subsequent text within budget instead of emitting image bytes', () => {
    const result = render('<p>Start</p><img src="data:image/png;base64,' + 'QUJD'.repeat(100) +
      '" alt="North exit"><p>Take the stairs.</p>');
    expect(result.markdown).toBe('Start\n\nNorth exit\n\nTake the stairs.');
    expect(result.truncated).toBe(false);
    expect(result.estimatedTokens).toBe(Math.ceil(result.markdown.length / 4));
  });

  it('drops decorative data images and retains labels inside ordinary links', () => {
    const result = render(`
      <img src="data:image/gif;base64,QUJD" alt="">
      <a href="/map"><img src=" DATA:IMAGE/SVG+XML,%3Csvg%2F%3E" alt="Map"></a>
      <a href="data:image/jpeg;base64,QUJD">Preview</a>`);
    expect(result.markdown).toBe('[Map](https://notes.example.test/map) Preview');
    expect(result.links).toEqual(['https://notes.example.test/map']);
  });

  it('leaves ordinary images and code examples intact', () => {
    const result = render('<img alt="Photo" src="/shot.jpg"><code>data:image/png;base64,QUJD</code>');
    expect(result.markdown).toContain('![Photo](https://notes.example.test/shot.jpg)');
    expect(result.markdown).toContain('`data:image/png;base64,QUJD`');
  });
});

describe('pages with multiple articles', () => {
  function render(body: string) {
    return distillHtml(body, 'https://bulletin.example.test/', {
      extractTables: true, includeLinks: true, maxMarkdownChars: 0,
    });
  }

  it('keeps all top-level articles in order without repeating nested articles or surrounding text', () => {
    const result = render(`
      <div>Outside</div>
      <section><article><h1>Spring</h1><a href="/a">Start</a>
        <article><h2>Update</h2><p>Bring a map.</p></article>
      </article></section>
      <aside><article>Ad</article></aside>
      <div><article><h1>Summer</h1><a href="/b">Finish</a>
        <table><tr><th>Day</th></tr><tr><td>Monday</td></tr></table>
      </article></div>`);
    expect(result.headings.map(h => h.text)).toEqual(['Spring', 'Update', 'Summer']);
    expect(result.markdown).toMatch(/Spring[\s\S]+Update[\s\S]+Summer/);
    expect(result.markdown.match(/Bring a map/g)).toHaveLength(1);
    expect(result.markdown).not.toMatch(/Outside|Ad/);
    expect(result.links).toEqual(['https://bulletin.example.test/a', 'https://bulletin.example.test/b']);
    expect(result.tables[0].rows).toEqual([{ Day: 'Monday' }]);
  });

  it('respects a main landmark containing several articles and its own introduction', () => {
    const result = render(`<article>Teaser</article>
      <div role="main"><p>Calendar</p><article>Autumn</article><article>Winter</article></div>`);
    expect(result.markdown).toBe('Calendar\n\nAutumn\n\nWinter');
  });

  it('ignores an empty first article and keeps example tables attached to later articles', () => {
    const result = render(`<div>Outside</div><article></article>
      <article><p>Routes</p><aside class="example">
        <table><tr><th>Trail</th></tr><tr><td>Blue</td></tr></table>
      </aside></article>`);
    expect(result.markdown).toBe('Routes');
    expect(result.tables).toEqual([{ headers: ['Trail'], rows: [{ Trail: 'Blue' }] }]);
  });
});

describe('JSON-LD node types', () => {
  function read(scripts: string) {
    return distillHtml(scripts + '<main><p>Catalog</p></main>', 'https://library.example.test/', {
      extractTables: false, includeLinks: false, maxMarkdownChars: 0,
    });
  }

  it('collects each type once across graph nodes, embedded objects and multiple scripts', () => {
    const result = read(`
      <script type="application/ld+json">{"@graph":[
        {"@type":["Book","CreativeWork"],"author":{"@type":"Person"}},
        {"@type":"Book","publisher":{"@type":"Organization"}}
      ]}</script>
      <script type="application/ld+json">[{"@type":"Person"},{"@type":"Library"}]</script>`);
    expect(result.jsonLdTypes).toEqual(['Book', 'CreativeWork', 'Person', 'Organization', 'Library']);
    expect(result.markdown).toBe('Catalog');
  });

  it('distinguishes node types from context definitions and typed literal values', () => {
    const { jsonLdTypes } = read(`<script type="application/ld+json">{
      "@context":{"chapter":{"@type":"@id"}},
      "@type":"Article",
      "dateCreated":{"@value":"2024-02-01","@type":"Date"},
      "payload":{"@type":"@json","@value":{"@type":"Example"}},
      "mainEntity":{"@type":"HowTo","step":[{"@type":"HowToStep"}]}
    }</script>`);
    expect(jsonLdTypes).toEqual(['Article', 'HowTo', 'HowToStep']);
  });

  it('isolates malformed scripts and honors the media type without scanning unrelated JSON', () => {
    const { jsonLdTypes } = read(`
      <script type="application/ld+json">{broken</script>
      <script type="application/json">{"@type":"Unrelated"}</script>
      <script type="Application/LD+JSON; charset=utf-8">
        {"@graph":{"@type":[null,7,"","  ","CollectionPage"]}}
      </script>`);
    expect(jsonLdTypes).toEqual(['CollectionPage']);
  });
});

describe('fenced code in documentation bundles', () => {
  function render(body: string, maxMarkdownChars = 0) {
    return distillHtml('<main>' + body + '</main>', 'https://guide.example.test/snippets', {
      extractTables: false, includeLinks: false, maxMarkdownChars,
    });
  }

  it('protects indented backticks and literal blank lines in a Markdown example', () => {
    const example = 'Start\n  ````\n\n\nSample\n  ````\nEnd';
    const html = '<pre><code class="language-md">' + example + '</code></pre><p>Resume.</p>';
    const result = render(html);
    expect(result.markdown).toBe('`````md\n' + example + '\n`````\n\nResume.');
    expect(result.truncated).toBe(false);
  });

  it('closes a shortened example before the notice and keeps the notice inside the limit', () => {
    const html = '<p>Guide</p><pre><code class="language-js">const label = "' + 'a'.repeat(100) + '";</code></pre>';
    const result = render(html, 64);
    expect(result.truncated).toBe(true);
    expect(result.markdown).toContain('```js\nconst label');
    expect(result.markdown.endsWith('\n```\n\n...[truncated]')).toBe(true);
    expect(result.markdown.length).toBeLessThanOrEqual(64);
    expect(result.estimatedTokens).toBe(Math.ceil(result.markdown.length / 4));
  });

  it('omits a fence that cannot fit and never cuts a Unicode pair', () => {
    const html = '<pre><code class="language-example">long example</code></pre>';
    expect(render(html, 22).markdown).toBe('...[truncated]');
    expect(render(html, 1).markdown).toHaveLength(1);
    const text = render('<p>OK\u{1f34e}' + 'x'.repeat(40) + '</p>', 19);
    expect(text.markdown).toBe('OK\n\n...[truncated]');
  });

  it('does not reopen a completed block when shortening subsequent prose', () => {
    const html = '<pre><code>done</code></pre><p>' + 'z'.repeat(60) + '</p>';
    const { markdown } = render(html, 44);
    expect(markdown).toBe('```\ndone\n```\n\n' + 'z'.repeat(14) + '\n\n...[truncated]');
  });
});

describe('document headings', () => {
  function render(html: string) {
    return distillHtml(html, 'https://handbook.example.test/print', {
      extractTables: true, includeLinks: true, maxMarkdownChars: 0,
    });
  }

  it('keeps article and section titles without bringing back site headers or controls', () => {
    const result = render(`
      <header><h1>Site name</h1></header>
      <main><article>
        <header>
          <h1><a href="/print">Print <code>guide</code></a><button>Copy</button></h1>
          <p>By the editors</p><nav><h2>Menu</h2></nav><a href="/share">Share</a>
        </header>
        <section><header><h2>Paper</h2></header><p>Choose a size.</p></section>
        <header role="banner"><h2>Promotion</h2></header>
      </article></main>`);
    expect(result.title).toBe('Print guide');
    expect(result.headings).toEqual([{ level: 1, text: 'Print guide' }, { level: 2, text: 'Paper' }]);
    expect(result.markdown).toBe('# Print `guide`\n\n## Paper\n\nChoose a size.');
    expect(result.links).toEqual([]);
    expect(result.sameOriginDocLinks).toEqual([]);
  });

  it('reports all six heading levels in the same order as the Markdown', () => {
    const result = render(`<article><h1>Parts</h1><h2>Frame</h2><h3>Support</h3>
      <h4>Feet</h4><h5>Pads</h5><h6>Thickness</h6></article>`);
    expect(result.headings.map(h => [h.level, h.text])).toEqual([
      [1, 'Parts'], [2, 'Frame'], [3, 'Support'], [4, 'Feet'], [5, 'Pads'], [6, 'Thickness'],
    ]);
    expect(result.markdown).toContain('##### Pads\n\n###### Thickness');
  });

  it('prefers title metadata and only uses a primary heading from the selected content', () => {
    const body = '<h1>Site</h1><div role="main"><h1>Manual</h1></div>';
    expect(render(body).title).toBe('Manual');
    expect(render('<meta property="og:title" content="Catalog">' + body).title).toBe('Catalog');
    expect(render('<title>Library</title>' + body).title).toBe('Library');
  });
});

describe('portable Markdown destinations', () => {
  function render(html: string, url = 'https://manual.example.test/v2/start/') {
    return distillHtml(html, url, { extractTables: false, includeLinks: false, maxMarkdownChars: 0 });
  }

  it('resolves links and images against the page directory before bundling', () => {
    const result = render(`<main>
      <a href="../install/?os=mac&amp;v=2#steps" title="Setup">Install</a>
      <a href="?lang=fr">French</a>
      <img src="/media/first step.png" alt="Preview">
      <img src="//static.example.test/logo.svg" alt="Logo">
    </main>`);
    expect(result.markdown).toContain('[Install](https://manual.example.test/v2/install/?os=mac&v=2#steps "Setup")');
    expect(result.markdown).toContain('[French](https://manual.example.test/v2/start/?lang=fr)');
    expect(result.markdown).toContain('![Preview](https://manual.example.test/media/first%20step.png)');
    expect(result.markdown).toContain('![Logo](https://static.example.test/logo.svg)');
    expect(result.links).toEqual([]);
    expect(result.sameOriginDocLinks).toEqual([
      'https://manual.example.test/v2/install/?os=mac&v=2',
      'https://manual.example.test/v2/start/?lang=fr',
    ]);
  });

  it('uses the first document base for Markdown without adding a crawl target', () => {
    const result = render(`<head><base href="../assets/"><base href="/ignored/"></head>
      <main><img src="diagram.svg" alt="Diagram"></main>`, 'https://manual.example.test/v2/start/index.html');
    expect(result.markdown).toBe('![Diagram](https://manual.example.test/v2/assets/diagram.svg)');
    expect(result.sameOriginDocLinks).toEqual([]);
  });

  it('falls back to the page URL and leaves explicit schemes, local anchors and code alone', () => {
    const { markdown } = render(`<head><base href="https://["></head><main>
      <a href="next">Next</a>
      <a href="#index">Index</a>
      <a href="mailto:help@example.test">Help</a>
      <a href="https://other.example.test">Other</a>
      <code>[sample](../file)</code>
    </main>`, 'https://manual.example.test/v2/intro.html');
    expect(markdown).toContain('[Next](https://manual.example.test/v2/next)');
    expect(markdown).toContain('[Index](#index)');
    expect(markdown).toContain('[Help](mailto:help@example.test)');
    expect(markdown).toContain('[Other](https://other.example.test)');
    expect(markdown).toContain('`[sample](../file)`');
  });
});

describe('document base and linked specifications', () => {
  const pageUrl = 'https://guide.example.test/manual/intro';
  const options = { extractTables: false, includeLinks: true, maxMarkdownChars: 0 };

  it('uses one base for output, document links and specification paths', () => {
    const page = distillHtml(`<head><base href="/v2/"><base href="/ignored/">
      <link rel="alternate" href="llms-full.txt?lang=en">
      </head><main>
        <a href="openapi.json?version=2&amp;lang=en#tags">Spec</a>
        <a href="swagger.json">Legacy</a>
        <a href="setup?os=linux#intro">Setup</a>
        <a href="help?file=openapi.json">Help</a>
      </main>`, pageUrl, options);
    const base = 'https://guide.example.test/v2/';
    const spec = base + 'openapi.json?version=2&lang=en';
    expect(page.markdown).toContain('[Spec](' + spec + '#tags)');
    expect(page.links).toEqual([spec, base + 'swagger.json', base + 'setup?os=linux', base + 'help?file=openapi.json']);
    expect(page.sameOriginDocLinks).toEqual([base + 'setup?os=linux', base + 'help?file=openapi.json']);
    expect(page.candidateSpecUrls).toEqual([base + 'llms-full.txt?lang=en', spec, base + 'swagger.json']);
  });

  it('keeps the original page as the origin for document following', () => {
    const page = distillHtml(`<base href="https://assets.example.test/v1/">
      <main><a href="guide">Other</a><a href="https://guide.example.test/start">Start</a></main>`,
      pageUrl, options);
    expect(page.links).toEqual(['https://assets.example.test/v1/guide', 'https://guide.example.test/start']);
    expect(page.sameOriginDocLinks).toEqual(['https://guide.example.test/start']);
  });

  it('falls back to the page directory and keeps distinct query variants', () => {
    const page = distillHtml(`<base href="https://["><main>
      <a href="openapi.json?rev=1#title">First</a>
      <a href="openapi.json?rev=1#detail">Detail</a>
      <a href="openapi.json?rev=2">Second</a>
    </main>`, pageUrl, options);
    expect(page.candidateSpecUrls).toEqual([
      'https://guide.example.test/manual/openapi.json?rev=1',
      'https://guide.example.test/manual/openapi.json?rev=2',
    ]);
    expect(page.links).toEqual(page.candidateSpecUrls);
    expect(page.sameOriginDocLinks).toEqual([]);
  });
});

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
    expect(result.markdown).not.toContain('[Pricing](');
    expect(result.markdown).not.toContain('[Blog](');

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
