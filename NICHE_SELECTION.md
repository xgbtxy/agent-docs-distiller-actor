# Niche Selection: Agent-Ready Web & Docs Distiller (`agent-docs-distiller`)

## Chosen Niche
**Agent-Ready Web & Docs Distiller + `llms.txt` & OpenAPI Extractor**

## Why This Niche Wins on Apify Store (PPE + x402)
1. **High Agentic Demand, Low Browserless Competition**:
   - Most Apify web scrapers (e.g., Website Content Crawler) boot full headless Chromium browsers, causing 5–30s cold starts, high memory usage (1–4 GB RAM), and high compute costs.
   - AI coding assistants, research agents, and MCP clients frequently only need **clean, boilerplate-free Markdown + structured JSON tables + API spec discovery** from public documentation sites, developer portals, and B2B SaaS pages.
2. **Zero-Login, 100% Public Web**:
   - Targets public HTML documentation, changelogs, pricing tables, `/llms.txt`, `/llms-full.txt`, and `/openapi.json` / `/swagger.json`.
   - Zero CAPTCHA/auth walls, zero private credentials required.
3. **Unique Compounding Moat for AI Agents**:
   - **Structured Table Extraction**: Automatically converts HTML `<table>` elements (pricing matrices, API parameter tables, rate-limit tables) into clean `{ headers, rows }` JSON objects instead of garbled text.
   - **Automatic `llms.txt` & OpenAPI Discovery**: Probes the target origin for `/llms.txt`, `/llms-full.txt`, `/openapi.json`, `/swagger.json`, and `<link rel="alternate">` / spec links, giving AI agents an instant machine-readable map of the entire product.
   - **Token Budget Awareness**: Computes `estimatedTokens` and supports `maxMarkdownChars` so agents never blow up their context window.
4. **Ideal Pay-Per-Event (PPE) & x402 Economics**:
   - `actor-start`: `$0.002` (covers run setup & validation)
   - `page-distilled`: `$0.005` per page (micro-priced for high-frequency agent calls; >95% gross margin on a 128–512 MB browserless Node container)
   - `spec-discovered`: `$0.010` per unique `llms.txt` or OpenAPI spec parsed
   - Apify Store offers **80% creator revenue share** and native **MCP / x402** buyer compatibility.
