# Agent-Ready Web & Docs Distiller (`agent-docs-distiller`)

> **Web to Markdown · Docs Distiller · LLM-Ready Content · x402 & MCP Compatible**

A fast, browserless **Pay-Per-Event (PPE)** Apify Actor that converts public web pages and developer documentation into **LLM-ready clean Markdown**, **structured JSON tables**, **heading outlines**, a single **`LLMS_FULL.md` RAG bundle**, and automatically discovers **`llms.txt` & OpenAPI/Swagger specifications**.

---

## Web to Markdown & Docs Distiller

- **Zero Browser Overhead**: Runs on pure HTTP `fetch` + `cheerio` + `turndown` in a lean 128–512 MB Node.js container. No Playwright or Chromium startup delay.
- **Boilerplate Stripping**: Automatically removes `<nav>`, `<footer>`, `<aside>`, `<script>`, `<style>`, cookie banners, and ads, focusing on `<main>` / `<article>` content.
- **Sitemap & Doc-Link Discovery**: Optionally seeds the crawl queue from `{origin}/sitemap.xml` (`sitemapSeed: true`) and follows same-origin documentation links (`followDocLinks: true`) up to `maxPages`.
- **Structured Table Extraction**: Converts HTML `<table>` elements (API parameters, pricing tiers, rate limits) into typed `{ headers, rows }` JSON objects.
- **Automatic `llms.txt` & OpenAPI Discovery**: Probes target origins for `/llms.txt`, `/llms-full.txt`, `/openapi.json`, `/swagger.json`, and HTML `<link>` spec references, returning parsed metadata (spec version, endpoint count, `llms.txt` sections).

---

## LLM-Ready Content (`OUTPUT` & `LLMS_FULL.md`)

Every run produces:
1. **Default Dataset (`items`)**: Per-page structured JSON records (`url`, `title`, `description`, `markdown`, `estimatedTokens`, `headings`, `tables`, `links`, `jsonLdTypes`, `discoveredSpecs`, `fetchedAt`).
2. **Key-Value Store `OUTPUT`**: Run summary JSON with `pagesProcessed`, `pagesFailed`, `specsDiscovered`, and the itemized PPE `charges` ledger.
3. **Key-Value Store `LLMS_FULL.md`**: A single RAG-ready Markdown bundle (`text/markdown`) combining all successfully distilled pages with a Table of Contents, source URLs, and per-page / total token estimates.

---

## Pay-Per-Event (PPE) Pricing

| Event Name | Title | Price (USD) | Trigger |
| :--- | :--- | :--- | :--- |
| `actor-start` | Actor Run Initialized | `$0.002` | Charged once per run |
| `page-distilled` | Page Distilled to Markdown & JSON | `$0.005` | Charged per successfully distilled page |
| `spec-discovered` | llms.txt or OpenAPI Spec Discovered | `$0.010` | Charged per unique spec discovered & parsed |

Failed HTTP fetches (4xx/5xx or timeouts) are recorded in the dataset as error items and are **never** charged `page-distilled`.

---

## x402 & MCP Compatible Usage

Compatible with **Apify Store PPE**, **Apify MCP Server (`mcp.apify.com`)**, **`mcpc` CLI**, and **x402 pay-per-call agent wallets**.

### Run via `mcpc` (MCP CLI)

```bash
mcpc https://mcp.apify.com tools-call call-actor \
  actor="<APIFY_USERNAME>/agent-docs-distiller" \
  input='{"urls":["https://docs.example.com/api"],"maxPages":5,"sitemapSeed":true,"followDocLinks":true}'
```

### Run via Apify REST API

```bash
curl -X POST "https://api.apify.com/v2/acts/<ACTOR_ID>/runs?token=<APIFY_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "urls": ["https://docs.example.com/api"],
    "maxPages": 5,
    "sitemapSeed": true,
    "followDocLinks": true,
    "discoverSpecs": true,
    "extractTables": true,
    "includeLinks": true,
    "maxMarkdownChars": 50000
  }'
```

Fetch the synthesized RAG bundle directly from the default Key-Value Store:

```bash
curl "https://api.apify.com/v2/key-value-stores/<STORE_ID>/records/LLMS_FULL.md?token=<APIFY_TOKEN>"
```

---

## Input Reference

| Field | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `urls` | `string[]` | *(required)* | One or more `http://` or `https://` seed URLs |
| `maxPages` | `integer` | `10` | Maximum pages to process (`1–200`) |
| `sitemapSeed` | `boolean` | `true` | Fetch `{origin}/sitemap.xml` to seed same-origin doc URLs |
| `followDocLinks` | `boolean` | `false` | Follow same-origin links found in distilled content |
| `discoverSpecs` | `boolean` | `true` | Probe for `llms.txt`, `llms-full.txt`, `openapi.json`, `swagger.json` |
| `extractTables` | `boolean` | `true` | Parse HTML `<table>` elements into `{ headers, rows }` JSON |
| `includeLinks` | `boolean` | `true` | Include deduplicated outbound/internal links |
| `maxMarkdownChars` | `integer` | `50000` | Truncate per-page Markdown beyond limit (`0` = unlimited) |
| `requestTimeoutMs` | `integer` | `15000` | Per-request HTTP timeout in milliseconds |

---

## Output Dataset Item Example

```json
{
  "url": "https://docs.example.com/api",
  "statusCode": 200,
  "title": "Example API Reference",
  "description": "REST and MCP endpoints for automation.",
  "markdown": "# Example API Reference\n\n...",
  "estimatedTokens": 412,
  "truncated": false,
  "headings": [
    { "level": 1, "text": "Example API Reference" },
    { "level": 2, "text": "Authentication" }
  ],
  "tables": [
    {
      "headers": ["Parameter", "Type", "Description"],
      "rows": [
        { "Parameter": "limit", "Type": "integer", "Description": "Max items" }
      ]
    }
  ],
  "links": ["https://docs.example.com/auth"],
  "jsonLdTypes": ["TechArticle"],
  "discoveredSpecs": [
    {
      "type": "llms.txt",
      "url": "https://docs.example.com/llms.txt",
      "title": "Example Docs",
      "summary": "Found 4 markdown links across 2 sections"
    },
    {
      "type": "openapi",
      "url": "https://docs.example.com/openapi.json",
      "title": "Example API",
      "specVersion": "3.1.0",
      "endpointCount": 12
    }
  ],
  "fetchedAt": "2026-12-05T14:00:00.000Z"
}
```

---

## Local Development & Verification

```bash
# Install dependencies
npm install

# Type-check
npx tsc --noEmit

# Run unit & integration tests (offline, fixture-based)
npm test

# Run local dry-run against HTML/llms.txt/OpenAPI fixtures
npm run dry-run
```
