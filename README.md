# Agent-Ready Web & Docs Distiller (`xgbtxy/agent-docs-distiller`)

> **Dual-Mode v1.1.0 (Batch + Native Apify Standby Streamable HTTP MCP Server `/mcp` + x402 AGI Spend Caps): Turn any public docs site or web page into boilerplate-free LLM Markdown, structured JSON tables, `llms.txt` / OpenAPI specs, and a single `LLMS_FULL.md` RAG bundle — in a lean 128–512 MB browserless Pay-Per-Event container.**

Built for **AI coding assistants, RAG pipelines, Apify MCP (`mcp.apify.com`), Direct Standby MCP (`/mcp`), and zero-account x402 USDC agent wallets (`agi.apify.com`)**. No Playwright or Chromium cold starts, no bloated HTML noise, and zero charges for failed or SSRF-blocked HTTP fetches.

---

## Why Use Agent-Ready Web & Docs Distiller?

- **Dual-Mode Execution (Batch + Instant Standby MCP `/mcp`)**: Run large multi-page batch crawls via Apify SDK/API, or query live in milliseconds over **Streamable HTTP MCP (`2025-06-18`)** via `https://xgbtxy--agent-docs-distiller.apify.actor/mcp` with isolated per-request state.
- **Browserless & Ultra-Fast (128–512 MB RAM)**: Pure HTTP `fetch` + `cheerio` + `turndown` eliminates 5–30s headless Chromium startup latency.
- **Built-In `maxTotalChargeUsd` Spend Cap**: Hard per-run / per-MCP-call USD budget guard (`0–100` USD) guarantees autonomous x402 and MCP agents never exceed their allotted micro-payment budget.
- **Clean LLM-Ready Markdown**: Automatically strips `<nav>`, `<footer>`, `<aside>`, `<header>`, `<script>`, `<style>`, cookie banners, and sidebars, focusing on `<main>` / `<article>` content with ATX headings and fenced code blocks.
- **Token Budget Protection**: Calculates `estimatedTokens` per page and enforces `maxMarkdownChars` so autonomous agents never overflow their context window.
- **Structured HTML Table Extraction**: Converts pricing matrices, API parameter tables, and rate-limit tables into clean `{ headers, rows }` JSON objects.
- **Automatic `llms.txt` & OpenAPI Discovery**: Probes target origins for `/llms.txt`, `/llms-full.txt`, `/openapi.json`, `/swagger.json`, and HTML `<link>` / `<a>` spec references, returning spec versions, endpoint counts, and link summaries.
- **Single-File RAG Bundle (`LLMS_FULL.md`)**: Every batch run and `distill_docs` MCP call synthesizes all distilled pages into a ready-to-embed `LLMS_FULL.md` bundle with a Table of Contents and token estimates.
- **Strict SSRF & Redirect Protection**: Blocks `localhost`, loopback (`127.0.0.0/8`, `::1`), RFC 1918 private ranges (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), link-local/cloud metadata (`169.254.0.0/16`, `fe80::/10`), IPv6 ULA (`fc00::/7`), unspecified `0.0.0.0`, non-`http:`/`https:` schemes, DNS rebinding, and redirects to internal hosts — **never charging `page-distilled` or `spec-discovered`**.

---

## Pay-Per-Event (PPE) Pricing

Pay strictly for successful output — readiness probes (`GET /`), health checks (`GET /health`), MCP discovery (`initialize`, `tools/list`), SSRF rejections, and failed HTTP responses (4xx/5xx or timeouts) **never charge** `page-distilled` or `spec-discovered`.

| Event Name | Event Title | Price (USD) | Billing Trigger |
| :--- | :--- | :---: | :--- |
| `actor-start` | Actor Run Initialized | **`$0.002`** | Charged once per batch run or valid Standby MCP tool execution |
| `page-distilled` | Page Distilled to Markdown & JSON | **`$0.005`** | Charged once per successfully distilled page |
| `spec-discovered` | `llms.txt` or OpenAPI Spec Discovered | **`$0.010`** | Charged once per unique spec discovered & parsed per origin |

### Typical Run Cost Examples

| Workload | Events Triggered | Total Cost (USD) |
| :--- | :--- | :---: |
| Single documentation page (`discoverSpecs: false`) | `1 × actor-start` + `1 × page-distilled` | **`$0.007`** |
| Origin spec probe (`discover_agent_specs` finding 2 specs) | `1 × actor-start` + `2 × spec-discovered` | **`$0.022`** |
| 10-page docs crawl + `llms.txt` & `openapi.json` | `1 × actor-start` + `10 × page-distilled` + `2 × spec-discovered` | **`$0.072`** |
| 50-page full docs RAG bundle (`LLMS_FULL.md`) + 2 specs | `1 × actor-start` + `50 × page-distilled` + `2 × spec-discovered` | **`$0.272`** |

---

## Connect via MCP & Zero-Account x402 USDC Agent Payments

### (a) Apify Hosted MCP Server (`mcp.apify.com`)

Expose `xgbtxy/agent-docs-distiller` directly inside Claude Desktop, Cursor, Windsurf, or VS Code via Apify's central MCP gateway:

```json
{
  "mcpServers": {
    "agent-docs-distiller": {
      "url": "https://mcp.apify.com?tools=xgbtxy/agent-docs-distiller",
      "headers": {
        "Authorization": "Bearer <APIFY_TOKEN>"
      }
    }
  }
}
```

Or invoke directly from the command line using `mcpc`:

```bash
mcpc "https://mcp.apify.com?tools=xgbtxy/agent-docs-distiller" \
  --header "Authorization: Bearer $APIFY_TOKEN" \
  tools-call xgbtxy-slash-agent-docs-distiller \
  urls:='["https://docs.apify.com/platform/actors"]' \
  maxPages:=5 \
  maxTotalChargeUsd:=0.05
```

### (b) Direct Standby Streamable HTTP MCP Server (`/mcp`)

Because `usesStandbyMode: true` and `webServerMcpPath: "/mcp"` are enabled in `.actor/actor.json`, MCP clients can connect straight to the Actor's native Standby container (`2025-06-18` Streamable HTTP JSON-RPC 2.0) for low-latency tool execution:

- **`distill_docs`** — Distills 1–100 public URLs into `{ items, summary, llmsFullMarkdown }` using isolated in-memory request state and `maxTotalChargeUsd` spend protection.
- **`discover_agent_specs`** — Probes a target origin for `/llms.txt`, `/llms-full.txt`, `/openapi.json`, and `/swagger.json` with SSRF validation.

```json
{
  "mcpServers": {
    "agent-docs-distiller-standby": {
      "url": "https://xgbtxy--agent-docs-distiller.apify.actor/mcp",
      "headers": {
        "Authorization": "Bearer <APIFY_TOKEN>"
      }
    }
  }
}
```

Test with `curl` against the Direct Standby `/mcp` endpoint:

```bash
curl -X POST "https://xgbtxy--agent-docs-distiller.apify.actor/mcp" \
  -H "Authorization: Bearer $APIFY_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/call",
    "params": {
      "name": "distill_docs",
      "arguments": {
        "urls": ["https://docs.apify.com/platform/actors/running/standby"],
        "maxPages": 3,
        "discoverSpecs": true,
        "maxTotalChargeUsd": 0.05
      }
    }
  }'
```

### (c) Zero-Account x402 USDC Agent Payment via Apify AGI (`agi.apify.com`)

Autonomous AI agents with an **x402 USDC wallet** (Base or Solana via Coinbase Agentic Wallet `awal` or `mcpc --x402`) need **zero human signup and zero credit card**:

1. Request an HTTP `402 Payment Required` challenge from `https://agi.apify.com/protocols/x402/prepaid-tokens?amount=1&currency=usd`.
2. Sign & settle the micro-payment via `awal` / `mcpc` to receive a temporary, spend-capped Apify Bearer token.
3. Call `https://mcp.apify.com?tools=xgbtxy/agent-docs-distiller` or `https://xgbtxy--agent-docs-distiller.apify.actor/mcp` with `maxTotalChargeUsd`.

```bash
# Mint a $1 spend-capped prepaid Apify token via x402 USDC wallet (awal)
PREPAID_JSON=$(npx awal x402 pay "https://agi.apify.com/protocols/x402/prepaid-tokens?amount=1&currency=usd" -X POST)
export APIFY_TOKEN=$(node -e 'console.log(JSON.parse(process.argv[1]).token)' "$PREPAID_JSON")

# Call Standby MCP server using the x402-minted token (see examples/x402-apify-mcp-client.mjs)
mcpc "https://xgbtxy--agent-docs-distiller.apify.actor/mcp" \
  --header "Authorization: Bearer $APIFY_TOKEN" \
  tools-call distill_docs \
  urls:='["https://docs.apify.com/platform/actors"]' \
  maxPages:=3 \
  maxTotalChargeUsd:=0.05

# Or run the bundled zero-dependency Node >=20 reference client:
node examples/x402-apify-mcp-client.mjs --dry-run
```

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
  "requestTimeoutMs": 15000,
  "maxTotalChargeUsd": 0.1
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
| `maxTotalChargeUsd` | `number` | `0` | Optional PPE / MCP / x402 spend cap in USD per run/request (`0` = unlimited, max `100`) |

---

## Output Structure & Real Examples

Every batch run produces three outputs linked in `.actor/output_schema.json` (and Standby `distill_docs` returns all three directly in `{ items, summary, llmsFullMarkdown }`):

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
  "fetchedAt": "2026-12-07T12:00:00.000Z"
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
  "finishedAt": "2026-12-07T12:00:00.120Z"
}
```

---

## Batch Mode SDK & REST API Usage

### Call via Apify TypeScript / JavaScript SDK (`apify-client`)

```ts
import { ApifyClient } from 'apify-client';

const client = new ApifyClient({ token: process.env.APIFY_TOKEN });

const run = await client.actor('xgbtxy/agent-docs-distiller').call({
  urls: ['https://docs.apify.com/platform/actors'],
  maxPages: 5,
  sitemapSeed: true,
  discoverSpecs: true,
  maxTotalChargeUsd: 0.08,
});

const { items } = await client.dataset(run.defaultDatasetId).listItems();
const llmsFull = await client.keyValueStore(run.defaultKeyValueStoreId).getRecord('LLMS_FULL.md');
console.log(`Distilled ${items.length} pages; LLMS_FULL.md = ${String(llmsFull?.value ?? '').length} chars`);
```

### Call via Apify REST API

```bash
curl -X POST "https://api.apify.com/v2/acts/xgbtxy~agent-docs-distiller/run-sync-get-dataset-items?token=$APIFY_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "urls": ["https://docs.apify.com/platform/actors"],
    "maxPages": 5,
    "sitemapSeed": true,
    "discoverSpecs": true,
    "extractTables": true,
    "maxTotalChargeUsd": 0.08
  }'
```

---

## Apify Console Reference (`XWSJGhc64GpQEDzCB`)

| Apify Console Field | Value |
| :--- | :--- |
| **GitHub Repository URL** | `https://github.com/xgbtxy/agent-docs-distiller-actor` |
| **Actor Slug / ID** | `xgbtxy/agent-docs-distiller` (`XWSJGhc64GpQEDzCB`) |
| **Version** | `1.1` (`v1.1.0` Dual-Mode Batch + Standby MCP `/mcp`) |
| **Title** | `Agent Docs Distiller (Markdown, Tables, llms.txt & OpenAPI)` |
| **Standby MCP Endpoint** | `https://xgbtxy--agent-docs-distiller.apify.actor/mcp` |
| **Apify Hosted MCP URL** | `https://mcp.apify.com?tools=xgbtxy/agent-docs-distiller` |
| **Categories** | `AI`, `DEVELOPER_TOOLS`, `OPEN_SOURCE` |
| **Pricing Model** | `Pay-Per-Event (PPE)` (`.actor/pay_per_event.json`) |

---

## Local Development & Verification

```bash
npm install
npm run typecheck
npm run build
npm test
npm run dry-run
node examples/x402-apify-mcp-client.mjs --dry-run
```

MIT licensed.
