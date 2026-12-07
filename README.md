# Agent-Ready Web & Docs Distiller (`agent-docs-distiller`)

> **Turn any public docs site or web page into boilerplate-free LLM Markdown, structured JSON tables, `llms.txt` / OpenAPI specs, and a single `LLMS_FULL.md` RAG bundle — in a lean 128–512 MB browserless Pay-Per-Event container.**

Built for **AI coding assistants, RAG pipelines, Apify MCP (`mcp.apify.com`), and x402 pay-per-call agent wallets**. No Playwright or Chromium cold starts, no bloated HTML noise, and zero charges for failed HTTP fetches.

---

## Why Use Agent-Ready Web & Docs Distiller?

- **Browserless & Ultra-Fast (128–512 MB RAM)**: Pure HTTP `fetch` + `cheerio` + `turndown` eliminates 5–30s headless Chromium startup latency.
- **Clean LLM-Ready Markdown**: Automatically strips `<nav>`, `<footer>`, `<aside>`, `<header>`, `<script>`, `<style>`, cookie banners, and sidebars, focusing on `<main>` / `<article>` content with ATX headings and fenced code blocks.
- **Token Budget Protection**: Calculates `estimatedTokens` per page and enforces `maxMarkdownChars` so autonomous agents never overflow their context window.
- **Structured HTML Table Extraction**: Converts pricing matrices, API parameter tables, and rate-limit tables into clean `{ headers, rows }` JSON objects.
- **Automatic `llms.txt` & OpenAPI Discovery**: Probes target origins for `/llms.txt`, `/llms-full.txt`, `/openapi.json`, `/swagger.json`, and HTML `<link>` / `<a>` spec references, returning spec versions, endpoint counts, and link summaries.
- **Sitemap & Doc-Link Crawling**: Optionally seeds the queue from `{origin}/sitemap.xml` (`sitemapSeed: true`) and follows same-origin documentation links (`followDocLinks: true`) up to `maxPages`.
- **Single-File RAG Bundle (`LLMS_FULL.md`)**: Every run synthesizes all distilled pages into a ready-to-embed `LLMS_FULL.md` file with a Table of Contents and token estimates.
- **Strict SSRF & Redirect Protection**: Blocks `localhost`, loopback (`127.0.0.0/8`, `::1`), RFC 1918 private ranges (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), link-local/cloud metadata (`169.254.0.0/16`, `fe80::/10`), IPv6 ULA (`fc00::/7`), unspecified `0.0.0.0`, non-`http:`/`https:` schemes, DNS rebinding, and redirects to internal hosts — without charging `page-distilled`.

---

## Pay-Per-Event (PPE) Pricing

Pay strictly for successful output — failed HTTP responses (4xx/5xx or timeouts) are logged as dataset error items and are **never charged** `page-distilled`.

| Event Name | Event Title | Price (USD) | Billing Trigger |
| :--- | :--- | :---: | :--- |
| `actor-start` | Actor Run Initialized | **`$0.002`** | Charged once per run after input validation |
| `page-distilled` | Page Distilled to Markdown & JSON | **`$0.005`** | Charged once per successfully distilled page |
| `spec-discovered` | `llms.txt` or OpenAPI Spec Discovered | **`$0.010`** | Charged once per unique spec discovered & parsed per origin |

### Typical Run Cost Examples

| Workload | Events Triggered | Total Cost (USD) |
| :--- | :--- | :---: |
| Single documentation page (`discoverSpecs: false`) | `1 × actor-start` + `1 × page-distilled` | **`$0.007`** |
| 10-page docs crawl + `llms.txt` & `openapi.json` | `1 × actor-start` + `10 × page-distilled` + `2 × spec-discovered` | **`$0.072`** |
| 50-page full docs RAG bundle (`LLMS_FULL.md`) + 2 specs | `1 × actor-start` + `50 × page-distilled` + `2 × spec-discovered` | **`$0.272`** |

---

## Input Reference & Example

### Complete Input JSON Example

```json
{
  "urls": [
    "https://docs.apify.com/platform/actors"
  ],
  "maxPages": 10,
  "sitemapSeed": true,
  "followDocLinks": false,
  "discoverSpecs": true,
  "extractTables": true,
  "includeLinks": true,
  "maxMarkdownChars": 50000,
  "requestTimeoutMs": 15000
}
```

### Field Reference

| Field | Type | Default | Description |
| :--- | :--- | :---: | :--- |
| `urls` | `string[]` | *(required)* | 1–100 public `http://` or `https://` seed URLs |
| `maxPages` | `integer` | `10` | Maximum pages to process (`1–200`) |
| `sitemapSeed` | `boolean` | `true` | Fetch `{origin}/sitemap.xml` to seed same-origin doc URLs |
| `followDocLinks` | `boolean` | `false` | Follow same-origin documentation links found in main content |
| `discoverSpecs` | `boolean` | `true` | Probe for `/llms.txt`, `/llms-full.txt`, `/openapi.json`, `/swagger.json` |
| `extractTables` | `boolean` | `true` | Parse HTML `<table>` elements into `{ headers, rows }` JSON |
| `includeLinks` | `boolean` | `true` | Include deduplicated HTTP/HTTPS links found in distilled content |
| `maxMarkdownChars` | `integer` | `50000` | Truncate per-page Markdown beyond limit (`0` = unlimited) |
| `requestTimeoutMs` | `integer` | `15000` | Per-request HTTP fetch timeout in milliseconds (`1000–60000`) |

---

## Output Structure & Real Examples

Every run produces three outputs linked in `.actor/output_schema.json`:

1. **Default Dataset (`items`)** — One structured JSON record per processed URL.
2. **Key-Value Store `OUTPUT`** — Run summary and itemized Pay-Per-Event charge ledger.
3. **Key-Value Store `LLMS_FULL.md`** — Combined `text/markdown` RAG bundle with Table of Contents and token counts.

### Dataset Item Example

```json
{
  "url": "https://docs.acme-agent.test/docs/api",
  "statusCode": 200,
  "title": "Acme Agent API - Developer Docs",
  "description": "Fast REST and MCP endpoints for autonomous AI agents.",
  "markdown": "# Acme Agent API\n\nWelcome to the **Acme Agent API**. Use these endpoints to query structured market feeds.\n\n## Authentication\n\nSee the [Authentication Guide](/docs/auth) or inspect our [llms.txt](/llms.txt).",
  "estimatedTokens": 94,
  "truncated": false,
  "headings": [
    { "level": 1, "text": "Acme Agent API" },
    { "level": 2, "text": "Authentication" },
    { "level": 2, "text": "Rate Limits & Pricing" }
  ],
  "tables": [
    {
      "headers": ["Plan", "RequestsPerMin", "PriceUsd"],
      "rows": [
        { "Plan": "Free", "RequestsPerMin": "60", "PriceUsd": "0.00" },
        { "Plan": "x402-PayPerCall", "RequestsPerMin": "600", "PriceUsd": "0.005" }
      ]
    }
  ],
  "links": [
    "https://docs.acme-agent.test/docs/auth",
    "https://docs.acme-agent.test/llms.txt"
  ],
  "jsonLdTypes": ["TechArticle"],
  "discoveredSpecs": [
    {
      "type": "llms.txt",
      "url": "https://docs.acme-agent.test/llms.txt",
      "title": "Acme Agent Docs",
      "linkCount": 3,
      "summary": "Found 3 markdown links across 2 sections"
    },
    {
      "type": "openapi",
      "url": "https://docs.acme-agent.test/openapi.json",
      "title": "Acme Agent API",
      "specVersion": "3.1.0",
      "endpointCount": 2,
      "summary": "Acme Agent API (3.1.0) with 2 paths"
    }
  ],
  "fetchedAt": "2026-12-06T12:00:00.000Z"
}
```

### Key-Value Store `OUTPUT` Summary Example

```json
{
  "pagesProcessed": 2,
  "pagesFailed": 0,
  "specsDiscovered": 2,
  "charges": [
    { "eventName": "actor-start", "count": 1, "unitPriceUsd": 0.002, "totalUsd": 0.002, "mode": "apify" },
    { "eventName": "spec-discovered", "count": 2, "unitPriceUsd": 0.01, "totalUsd": 0.02, "mode": "apify" },
    { "eventName": "page-distilled", "count": 1, "unitPriceUsd": 0.005, "totalUsd": 0.005, "mode": "apify" },
    { "eventName": "page-distilled", "count": 1, "unitPriceUsd": 0.005, "totalUsd": 0.005, "mode": "apify" }
  ],
  "totalChargedUsd": 0.032,
  "finishedAt": "2026-12-06T12:00:00.120Z"
}
```

---

## Use with Apify MCP, x402 & SDKs

### 1. Claude Desktop / Cursor (`mcp.apify.com`)

Add the Apify Hosted MCP Server to your MCP client config and expose this Actor directly as a tool:

```json
{
  "mcpServers": {
    "apify-docs-distiller": {
      "url": "https://mcp.apify.com/?actors=<APIFY_USERNAME>/agent-docs-distiller",
      "headers": {
        "Authorization": "Bearer <APIFY_TOKEN>"
      }
    }
  }
}
```

### 2. Call via `mcpc` CLI (MCP / x402 Agent Workflows)

```bash
mcpc https://mcp.apify.com tools-call call-actor \
  actor="<APIFY_USERNAME>/agent-docs-distiller" \
  input='{"urls":["https://docs.apify.com/platform/actors"],"maxPages":5,"sitemapSeed":true,"discoverSpecs":true}'
```

### 3. Call via Apify TypeScript / JavaScript SDK (`apify-client`)

```ts
import { ApifyClient } from 'apify-client';

const client = new ApifyClient({ token: process.env.APIFY_TOKEN });

const run = await client.actor('<APIFY_USERNAME>/agent-docs-distiller').call({
  urls: ['https://docs.apify.com/platform/actors'],
  maxPages: 5,
  sitemapSeed: true,
  discoverSpecs: true,
});

const { items } = await client.dataset(run.defaultDatasetId).listItems();
const llmsFull = await client.keyValueStore(run.defaultKeyValueStoreId).getRecord('LLMS_FULL.md');
console.log(`Distilled ${items.length} pages; LLMS_FULL.md = ${String(llmsFull?.value ?? '').length} chars`);
```

### 4. Call via Apify REST API (or x402-Enabled HTTP Proxy)

```bash
curl -X POST "https://api.apify.com/v2/acts/<ACTOR_ID>/run-sync-get-dataset-items?token=<APIFY_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "urls": ["https://docs.apify.com/platform/actors"],
    "maxPages": 5,
    "sitemapSeed": true,
    "discoverSpecs": true,
    "extractTables": true
  }'
```

Download the synthesized RAG bundle directly from the default Key-Value Store:

```bash
curl "https://api.apify.com/v2/key-value-stores/<STORE_ID>/records/LLMS_FULL.md?token=<APIFY_TOKEN>"
```

---

## Apify Console Quick-Publish Reference

Use the exact values below when importing this repository from Git in Apify Console and publishing to Apify Store:

| Apify Console Field | Copy-Paste Value |
| :--- | :--- |
| **GitHub Repository URL** | `https://github.com/xgbtxy/agent-docs-distiller-actor` |
| **Actor Name** | `agent-docs-distiller` |
| **Title** | `Agent-Ready Web & Docs Distiller (Markdown, Tables, llms.txt & OpenAPI)` |
| **SEO Description** | `Fast, browserless Pay-Per-Event (PPE) Actor for AI Agents & MCP workflows. Converts public web pages and developer docs into clean LLM-ready Markdown, structured JSON tables, metadata, and automatically discovers llms.txt & OpenAPI specs.` |
| **Categories** | `AI`, `DEVELOPER_TOOLS`, `AUTOMATION` |
| **Pricing Model** | `Pay-Per-Event (PPE)` (`.actor/pay_per_event.json`) |
| **PPE Event 1** | `actor-start` — `$0.002` *(Actor Run Initialized)* |
| **PPE Event 2** | `page-distilled` — `$0.005` *(Page Distilled to Markdown & JSON)* |
| **PPE Event 3** | `spec-discovered` — `$0.01` *(llms.txt or OpenAPI Spec Discovered)* |

---

## Local Development & Verification

```bash
npm install
npx tsc --noEmit
npm run build
npm test
npm run dry-run
```

MIT licensed.
