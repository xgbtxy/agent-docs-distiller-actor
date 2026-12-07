import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FetchLike } from '../src/discovery.js';
import { startStandbyServer, type StandbyServerHandle } from '../src/standby.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixturesDir = resolve(__dirname, '../fixtures');

const sampleDocs = readFileSync(resolve(fixturesDir, 'sample-docs.html'), 'utf-8');
const sampleAuth = readFileSync(resolve(fixturesDir, 'sample-auth.html'), 'utf-8');
const llmsTxt = readFileSync(resolve(fixturesDir, 'llms.txt'), 'utf-8');
const openApiJson = readFileSync(resolve(fixturesDir, 'openapi.json'), 'utf-8');

function createFixtureFetch(): FetchLike {
  const responses: Record<string, { status: number; body: string }> = {
    'https://docs.acme-agent.test/docs/api': { status: 200, body: sampleDocs },
    'https://docs.acme-agent.test/docs/auth': { status: 200, body: sampleAuth },
    'https://docs.acme-agent.test/llms.txt': { status: 200, body: llmsTxt },
    'https://docs.acme-agent.test/openapi.json': { status: 200, body: openApiJson },
    'https://docs.acme-agent.test/docs/p3': {
      status: 200,
      body: '<html><head><title>Page 3</title></head><body><main><h1>Page Three</h1><p>Third doc page.</p></main></body></html>',
    },
  };

  return async (url) => {
    const hit = responses[url];
    if (!hit) {
      return { ok: false, status: 404, text: async () => 'Not Found' };
    }
    return {
      ok: hit.status >= 200 && hit.status < 300,
      status: hit.status,
      text: async () => hit.body,
    };
  };
}

describe('Standby Streamable HTTP MCP Server (src/standby.ts)', () => {
  let activeHandle: StandbyServerHandle | null = null;

  afterEach(async () => {
    if (activeHandle) {
      await activeHandle.close();
      activeHandle = null;
    }
  });

  it('1. serves Apify readiness probe (200 "Ready"), metadata, /health, and CORS OPTIONS with zero PPE charges', async () => {
    const chargeMock = vi.fn(async () => ({}));
    activeHandle = await startStandbyServer({
      port: 0,
      fetchFn: createFixtureFetch(),
      chargeClient: { charge: chargeMock },
    });

    // Readiness probe
    const probeRes = await fetch(`${activeHandle.url}/`, {
      headers: { 'x-apify-container-server-readiness-probe': '1' },
    });
    expect(probeRes.status).toBe(200);
    expect(await probeRes.text()).toBe('Ready');

    // Root metadata
    const metaRes = await fetch(`${activeHandle.url}/`);
    expect(metaRes.status).toBe(200);
    const meta = await metaRes.json();
    expect(meta).toEqual({
      actor: 'xgbtxy/agent-docs-distiller',
      version: '1.1.0',
      mode: 'standby-mcp',
      mcpEndpoint: '/mcp',
      payPerEvent: {
        'actor-start': 0.002,
        'page-distilled': 0.005,
        'spec-discovered': 0.01,
      },
      apifyMcpUrl: 'https://mcp.apify.com?tools=xgbtxy/agent-docs-distiller',
      x402AgiPrepaidUrl: 'https://agi.apify.com/protocols/x402/prepaid-tokens',
    });

    // Health check
    const healthRes = await fetch(`${activeHandle.url}/health`);
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toEqual({
      ok: true,
      mode: 'standby-mcp',
      version: '1.1.0',
    });

    // CORS preflight OPTIONS
    const optionsRes = await fetch(`${activeHandle.url}/mcp`, { method: 'OPTIONS' });
    expect(optionsRes.status).toBe(204);
    expect(optionsRes.headers.get('access-control-allow-origin')).toBe('*');
    expect(optionsRes.headers.get('access-control-allow-methods')).toContain('POST');
    expect(optionsRes.headers.get('access-control-allow-headers')).toContain('Mcp-Session-Id');

    expect(chargeMock).not.toHaveBeenCalled();
  });

  it('2. negotiates MCP initialize protocol versions, handles notifications/initialized with HTTP 202 empty body, and answers ping/resources/prompts', async () => {
    const chargeMock = vi.fn(async () => ({}));
    activeHandle = await startStandbyServer({
      port: 0,
      fetchFn: createFixtureFetch(),
      chargeClient: { charge: chargeMock },
    });

    for (const requestedVersion of ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']) {
      const initRes = await fetch(`${activeHandle.url}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: `init-${requestedVersion}`,
          method: 'initialize',
          params: { protocolVersion: requestedVersion },
        }),
      });
      expect(initRes.status).toBe(200);
      const initBody = await initRes.json();
      expect(initBody.result).toEqual({
        protocolVersion: requestedVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: {
          name: 'agent-docs-distiller',
          title: 'Agent Docs Distiller (PPE + x402 MCP)',
          version: '1.1.0',
        },
      });
    }

    // Fallback to default 2025-06-18 for unknown version
    const fallbackRes = await fetch(`${activeHandle.url}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 99,
        method: 'initialize',
        params: { protocolVersion: '1999-01-01' },
      }),
    });
    expect((await fallbackRes.json()).result.protocolVersion).toBe('2025-06-18');

    // notifications/initialized -> HTTP 202 Accepted with empty body
    const notifRes = await fetch(`${activeHandle.url}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      }),
    });
    expect(notifRes.status).toBe(202);
    expect(await notifRes.text()).toBe('');

    // ping, resources/list, prompts/list
    for (const [method, expected] of [
      ['ping', {}],
      ['resources/list', { resources: [] }],
      ['prompts/list', { prompts: [] }],
    ] as const) {
      const res = await fetch(`${activeHandle.url}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: method, method }),
      });
      expect(res.status).toBe(200);
      expect((await res.json()).result).toEqual(expected);
    }

    expect(chargeMock).not.toHaveBeenCalled();
  });

  it('3. exposes strict tools/list schemas with additionalProperties: false and read-only annotations', async () => {
    activeHandle = await startStandbyServer({
      port: 0,
      fetchFn: createFixtureFetch(),
      chargeClient: { charge: async () => ({}) },
    });

    const listRes = await fetch(`${activeHandle.url}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(listRes.status).toBe(200);
    const { result } = await listRes.json();
    expect(result.tools).toHaveLength(2);
    expect(result.tools.map((t: { name: string }) => t.name)).toEqual([
      'distill_docs',
      'discover_agent_specs',
    ]);

    for (const tool of result.tools) {
      expect(tool.title).toBeTruthy();
      expect(tool.inputSchema.type).toBe('object');
      expect(tool.inputSchema.additionalProperties).toBe(false);
      expect(tool.annotations).toEqual({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      });
    }
  });

  it('4. returns HTTP 400 -32700 on malformed JSON and -32600 on invalid JSON-RPC envelopes', async () => {
    const chargeMock = vi.fn(async () => ({}));
    activeHandle = await startStandbyServer({
      port: 0,
      fetchFn: createFixtureFetch(),
      chargeClient: { charge: chargeMock },
    });

    // Malformed JSON -> 400 -32700
    const badJsonRes = await fetch(`${activeHandle.url}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"jsonrpc": "2.0", "method": "ping",',
    });
    expect(badJsonRes.status).toBe(400);
    const badJsonBody = await badJsonRes.json();
    expect(badJsonBody.error.code).toBe(-32700);

    // Non-object / missing method -> 400 -32600
    for (const invalidPayload of ['[]', '"hello"', '123', '{}', '{"jsonrpc":"2.0"}']) {
      const invalidRes = await fetch(`${activeHandle.url}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: invalidPayload,
      });
      expect(invalidRes.status).toBe(400);
      const invalidBody = await invalidRes.json();
      expect(invalidBody.error.code).toBe(-32600);
    }

    expect(chargeMock).not.toHaveBeenCalled();
  });

  it('5. charges PPE events accurately for distill_docs and discover_agent_specs and enforces maxTotalChargeUsd spend caps', async () => {
    const events: Array<{ eventName: string; count?: number }> = [];
    activeHandle = await startStandbyServer({
      port: 0,
      fetchFn: createFixtureFetch(),
      chargeClient: {
        charge: async (opts) => {
          events.push(opts);
        },
      },
    });

    // Full distill_docs call (2 pages + 2 specs = $0.002 + $0.020 + $0.010 = $0.032)
    const distillRes = await fetch(`${activeHandle.url}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'call-1',
        method: 'tools/call',
        params: {
          name: 'distill_docs',
          arguments: {
            urls: ['https://docs.acme-agent.test/docs/api'],
            maxPages: 5,
            sitemapSeed: false,
            followDocLinks: true,
            discoverSpecs: true,
          },
        },
      }),
    });
    expect(distillRes.status).toBe(200);
    const distillRpc = await distillRes.json();
    expect(distillRpc.result.isError).toBe(false);
    const parsedDistill = JSON.parse(distillRpc.result.content[0].text);
    expect(parsedDistill.items).toHaveLength(2);
    expect(parsedDistill.summary.pagesProcessed).toBe(2);
    expect(parsedDistill.summary.specsDiscovered).toBe(2);
    expect(parsedDistill.summary.totalChargedUsd).toBe(0.032);
    expect(parsedDistill.llmsFullMarkdown).toContain('# Distilled Documentation Bundle (LLMS_FULL.md)');

    // Spend-capped distill_docs call: maxTotalChargeUsd = 0.012 ($0.002 start + 2 * $0.005 pages = $0.012; stops before 3rd page)
    events.length = 0;
    const cappedRes = await fetch(`${activeHandle.url}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'call-capped',
        method: 'tools/call',
        params: {
          name: 'distill_docs',
          arguments: {
            urls: [
              'https://docs.acme-agent.test/docs/api',
              'https://docs.acme-agent.test/docs/auth',
              'https://docs.acme-agent.test/docs/p3',
            ],
            maxPages: 10,
            sitemapSeed: false,
            followDocLinks: false,
            discoverSpecs: false,
            maxTotalChargeUsd: 0.012,
          },
        },
      }),
    });
    const cappedPayload = JSON.parse((await cappedRes.json()).result.content[0].text);
    expect(cappedPayload.summary.pagesProcessed).toBe(2);
    expect(cappedPayload.summary.totalChargedUsd).toBe(0.012);
    expect(cappedPayload.summary.totalChargedUsd).toBeLessThanOrEqual(0.012);

    // discover_agent_specs call (actor-start $0.002 + 2 * spec-discovered $0.020 = $0.022)
    events.length = 0;
    const specsRes = await fetch(`${activeHandle.url}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'call-specs',
        method: 'tools/call',
        params: {
          name: 'discover_agent_specs',
          arguments: {
            url: 'https://docs.acme-agent.test/docs/api',
          },
        },
      }),
    });
    const specsRpc = await specsRes.json();
    expect(specsRpc.result.isError).toBe(false);
    const specsPayload = JSON.parse(specsRpc.result.content[0].text);
    expect(specsPayload.specsDiscovered).toBe(2);
    expect(specsPayload.totalChargedUsd).toBe(0.022);
    expect(events).toEqual([
      { eventName: 'actor-start', count: 1 },
      { eventName: 'spec-discovered', count: 2 },
    ]);
  });

  it('6. blocks SSRF targets with zero page-distilled / spec-discovered charges and isolates concurrent Standby requests', async () => {
    const chargeEvents: Array<{ eventName: string; count?: number }> = [];
    const concurrentFetch: FetchLike = async (url) => {
      if (url === 'https://alpha.agent.test/docs') {
        await new Promise((r) => setTimeout(r, 30));
        return {
          ok: true,
          status: 200,
          text: async () =>
            '<html><head><title>Alpha Docs</title></head><body><main><h1>Alpha Exclusive Content</h1></main></body></html>',
        };
      }
      if (url === 'https://beta.agent.test/docs') {
        await new Promise((r) => setTimeout(r, 5));
        return {
          ok: true,
          status: 200,
          text: async () =>
            '<html><head><title>Beta Docs</title></head><body><main><h1>Beta Exclusive Content</h1></main></body></html>',
        };
      }
      return { ok: false, status: 404, text: async () => 'Not Found' };
    };

    activeHandle = await startStandbyServer({
      port: 0,
      fetchFn: concurrentFetch,
      chargeClient: {
        charge: async (opts) => {
          chargeEvents.push(opts);
        },
      },
    });

    // 6a. SSRF-blocked discover_agent_specs -> isError: true & ZERO charges
    const ssrfSpecsRes = await fetch(`${activeHandle.url}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'ssrf-specs',
        method: 'tools/call',
        params: {
          name: 'discover_agent_specs',
          arguments: { url: 'http://169.254.169.254/latest/meta-data/' },
        },
      }),
    });
    const ssrfSpecsBody = await ssrfSpecsRes.json();
    expect(ssrfSpecsBody.result.isError).toBe(true);
    expect(chargeEvents).toHaveLength(0);

    // 6b. SSRF-blocked distill_docs -> ZERO page-distilled and ZERO spec-discovered charges
    const ssrfDistillRes = await fetch(`${activeHandle.url}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'ssrf-distill',
        method: 'tools/call',
        params: {
          name: 'distill_docs',
          arguments: {
            urls: ['http://127.0.0.1:8080/internal'],
            sitemapSeed: false,
            discoverSpecs: true,
          },
        },
      }),
    });
    const ssrfDistillBody = await ssrfDistillRes.json();
    expect(ssrfDistillBody.result.isError).toBe(true);
    expect(
      chargeEvents.filter(
        (e) => e.eventName === 'page-distilled' || e.eventName === 'spec-discovered',
      ),
    ).toHaveLength(0);

    // 6c. Concurrent Standby requests isolation (Alpha slower than Beta, no cross-talk)
    const [alphaRes, betaRes] = await Promise.all([
      fetch(`${activeHandle.url}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 'req-alpha',
          method: 'tools/call',
          params: {
            name: 'distill_docs',
            arguments: {
              urls: ['https://alpha.agent.test/docs'],
              sitemapSeed: false,
              discoverSpecs: false,
            },
          },
        }),
      }),
      fetch(`${activeHandle.url}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 'req-beta',
          method: 'tools/call',
          params: {
            name: 'distill_docs',
            arguments: {
              urls: ['https://beta.agent.test/docs'],
              sitemapSeed: false,
              discoverSpecs: false,
            },
          },
        }),
      }),
    ]);

    const alphaPayload = JSON.parse((await alphaRes.json()).result.content[0].text);
    const betaPayload = JSON.parse((await betaRes.json()).result.content[0].text);

    expect(alphaPayload.items).toHaveLength(1);
    expect(alphaPayload.items[0].url).toBe('https://alpha.agent.test/docs');
    expect(alphaPayload.llmsFullMarkdown).toContain('Alpha Exclusive Content');
    expect(alphaPayload.llmsFullMarkdown).not.toContain('Beta Exclusive Content');

    expect(betaPayload.items).toHaveLength(1);
    expect(betaPayload.items[0].url).toBe('https://beta.agent.test/docs');
    expect(betaPayload.llmsFullMarkdown).toContain('Beta Exclusive Content');
    expect(betaPayload.llmsFullMarkdown).not.toContain('Alpha Exclusive Content');
  });
});
