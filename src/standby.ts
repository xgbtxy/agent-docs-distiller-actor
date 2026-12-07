import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { z } from 'zod';
import { defaultFetch, runActor, type ActorDeps } from './actor.js';
import { ChargeTracker, PPE_PRICES_USD, type ChargeClient } from './charging.js';
import { discoverSpecsForOrigin } from './discovery.js';
import { ssrfViolation } from './ssrf.js';
import {
  ActorInputSchema,
  type DistilledPage,
  type PageErrorItem,
  type RunSummary,
} from './types.js';

export const ACTOR_VERSION = '1.1.0';
export const DEFAULT_MCP_PROTOCOL_VERSION = '2025-06-18';
export const SUPPORTED_MCP_PROTOCOL_VERSIONS = [
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
] as const;

const MAX_BODY_BYTES = 1_048_576; // 1 MiB JSON-RPC payload cap

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers':
    'Content-Type, Accept, Authorization, Mcp-Session-Id, Mcp-Protocol-Version',
};

const READ_ONLY_TOOL_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

const DistillDocsToolArgsSchema = ActorInputSchema.strict();

const DiscoverAgentSpecsToolArgsSchema = z
  .object({
    url: z.string().min(1, 'Target URL is required'),
    requestTimeoutMs: z.number().int().min(1000).max(60000).default(15000),
    maxTotalChargeUsd: z.number().min(0).max(100).default(0),
  })
  .strict();

export const STANDBY_MCP_TOOLS = [
  {
    name: 'distill_docs',
    title: 'Distill Web & Developer Docs to LLM Markdown',
    description:
      'Distills 1–100 public documentation or web URLs into boilerplate-free LLM Markdown, structured JSON tables, an LLMS_FULL.md RAG bundle, and optional llms.txt / OpenAPI spec metadata with strict SSRF protection and optional maxTotalChargeUsd PPE spend cap.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['urls'],
      properties: {
        urls: {
          type: 'array',
          items: { type: 'string', format: 'uri' },
          minItems: 1,
          maxItems: 100,
          description: '1–100 public HTTP/HTTPS URLs to distill into clean Markdown and structured JSON.',
        },
        maxPages: {
          type: 'integer',
          minimum: 1,
          maximum: 200,
          default: 10,
          description: 'Maximum number of pages to process.',
        },
        sitemapSeed: {
          type: 'boolean',
          default: true,
          description: 'Seed same-origin documentation URLs from {origin}/sitemap.xml up to maxPages.',
        },
        followDocLinks: {
          type: 'boolean',
          default: false,
          description: 'Follow same-origin documentation links extracted from main content up to maxPages.',
        },
        discoverSpecs: {
          type: 'boolean',
          default: true,
          description: 'Probe each target origin for /llms.txt, /llms-full.txt, /openapi.json, and /swagger.json.',
        },
        extractTables: {
          type: 'boolean',
          default: true,
          description: 'Parse HTML <table> elements into structured { headers, rows } JSON objects.',
        },
        includeLinks: {
          type: 'boolean',
          default: true,
          description: 'Include deduplicated HTTP/HTTPS links discovered in distilled content.',
        },
        maxMarkdownChars: {
          type: 'integer',
          minimum: 0,
          maximum: 500000,
          default: 50000,
          description: 'Truncate distilled Markdown per page beyond this character limit (0 = unlimited).',
        },
        requestTimeoutMs: {
          type: 'integer',
          minimum: 1000,
          maximum: 60000,
          default: 15000,
          description: 'Per-request HTTP fetch timeout in milliseconds.',
        },
        maxTotalChargeUsd: {
          type: 'number',
          minimum: 0,
          maximum: 100,
          default: 0,
          description: 'Optional PPE / MCP / x402 spend cap in USD per request (0 = unlimited).',
        },
      },
    },
    annotations: READ_ONLY_TOOL_ANNOTATIONS,
  },
  {
    name: 'discover_agent_specs',
    title: 'Discover llms.txt & OpenAPI Agent Specs',
    description:
      'Probes a public target URL origin for /llms.txt, /llms-full.txt, /openapi.json, and /swagger.json with strict SSRF protection, returning structured spec versions, endpoint counts, and link summaries.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['url'],
      properties: {
        url: {
          type: 'string',
          format: 'uri',
          description: 'Public HTTP/HTTPS URL or origin to probe for llms.txt and OpenAPI specifications.',
        },
        requestTimeoutMs: {
          type: 'integer',
          minimum: 1000,
          maximum: 60000,
          default: 15000,
          description: 'Per-probe HTTP fetch timeout in milliseconds.',
        },
        maxTotalChargeUsd: {
          type: 'number',
          minimum: 0,
          maximum: 100,
          default: 0,
          description: 'Optional PPE / MCP / x402 spend cap in USD per request (0 = unlimited).',
        },
      },
    },
    annotations: READ_ONLY_TOOL_ANNOTATIONS,
  },
] as const;

export type StandbyDeps = Partial<ActorDeps & { port?: number; chargeClient?: ChargeClient }>;

export interface StandbyServerHandle {
  server: Server;
  port: number;
  url: string;
  close: () => Promise<void>;
}

type JsonRpcId = string | number | null;

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    ...CORS_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function sendJsonRpcResult(res: ServerResponse, id: JsonRpcId, result: unknown): void {
  sendJson(res, 200, {
    jsonrpc: '2.0',
    id,
    result,
  });
}

function sendJsonRpcError(
  res: ServerResponse,
  statusCode: number,
  id: JsonRpcId,
  code: number,
  message: string,
  data?: unknown,
): void {
  sendJson(res, statusCode, {
    jsonrpc: '2.0',
    id,
    error: data === undefined ? { code, message } : { code, message, data },
  });
}

async function readRequestBody(req: IncomingMessage): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    req.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      totalBytes += buf.length;
      if (totalBytes > MAX_BODY_BYTES) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    req.on('error', reject);
  });
}

function negotiateProtocolVersion(requested: unknown): string {
  if (
    typeof requested === 'string' &&
    (SUPPORTED_MCP_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
  ) {
    return requested;
  }
  return DEFAULT_MCP_PROTOCOL_VERSION;
}

function normalizeRpcId(rawId: unknown): JsonRpcId {
  if (typeof rawId === 'string' || typeof rawId === 'number' || rawId === null) {
    return rawId;
  }
  return null;
}

/**
 * Creates a pure node:http Standby Web & Streamable HTTP MCP Server for Apify Standby Mode.
 */
export function createStandbyServer(deps: StandbyDeps = {}): Server {
  const fetchFn = deps.fetchFn ?? defaultFetch;
  const guard = deps.guard ?? ssrfViolation;
  const chargeClient = deps.chargeClient;

  return createServer(async (req, res) => {
    try {
      const method = (req.method ?? 'GET').toUpperCase();
      const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;

      if (method === 'OPTIONS') {
        res.writeHead(204, CORS_HEADERS);
        res.end();
        return;
      }

      if (method === 'GET' && pathname === '/') {
        if (req.headers['x-apify-container-server-readiness-probe'] !== undefined) {
          const readyText = 'Ready';
          res.writeHead(200, {
            ...CORS_HEADERS,
            'Content-Type': 'text/plain; charset=utf-8',
            'Content-Length': Buffer.byteLength(readyText),
          });
          res.end(readyText);
          return;
        }

        sendJson(res, 200, {
          actor: 'xgbtxy/agent-docs-distiller',
          version: ACTOR_VERSION,
          mode: 'standby-mcp',
          mcpEndpoint: '/mcp',
          payPerEvent: {
            'actor-start': PPE_PRICES_USD['actor-start'],
            'page-distilled': PPE_PRICES_USD['page-distilled'],
            'spec-discovered': PPE_PRICES_USD['spec-discovered'],
          },
          apifyMcpUrl: 'https://mcp.apify.com?tools=xgbtxy/agent-docs-distiller',
          x402AgiPrepaidUrl: 'https://agi.apify.com/protocols/x402/prepaid-tokens',
        });
        return;
      }

      if (method === 'GET' && pathname === '/health') {
        sendJson(res, 200, {
          ok: true,
          mode: 'standby-mcp',
          version: ACTOR_VERSION,
        });
        return;
      }

      if (pathname === '/mcp') {
        if (method !== 'POST') {
          res.writeHead(405, {
            ...CORS_HEADERS,
            Allow: 'POST, OPTIONS',
            'Content-Type': 'application/json; charset=utf-8',
          });
          res.end(
            JSON.stringify({
              error: 'Method Not Allowed. Send JSON-RPC 2.0 POST requests to /mcp.',
            }),
          );
          return;
        }

        let rawBody: string;
        try {
          rawBody = await readRequestBody(req);
        } catch {
          sendJsonRpcError(res, 400, null, -32600, 'Invalid Request: Payload exceeds size limit');
          return;
        }

        let parsed: unknown;
        try {
          if (!rawBody.trim()) {
            throw new SyntaxError('Empty body');
          }
          parsed = JSON.parse(rawBody);
        } catch {
          sendJsonRpcError(res, 400, null, -32700, 'Parse error');
          return;
        }

        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          sendJsonRpcError(res, 400, null, -32600, 'Invalid Request');
          return;
        }

        const msg = parsed as Record<string, unknown>;
        const hasId = 'id' in msg && msg.id !== undefined;
        const rpcId = normalizeRpcId(msg.id);

        if (
          msg.jsonrpc !== '2.0' ||
          typeof msg.method !== 'string' ||
          msg.method.trim().length === 0 ||
          (hasId &&
            typeof msg.id !== 'string' &&
            typeof msg.id !== 'number' &&
            msg.id !== null)
        ) {
          sendJsonRpcError(res, 400, rpcId, -32600, 'Invalid Request');
          return;
        }

        // JSON-RPC 2.0 Notifications (e.g. notifications/initialized) MUST return HTTP 202 with empty body
        if (!hasId) {
          res.writeHead(202, CORS_HEADERS);
          res.end();
          return;
        }

        const rpcMethod = msg.method;
        const params =
          msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params)
            ? (msg.params as Record<string, unknown>)
            : {};

        switch (rpcMethod) {
          case 'initialize': {
            const protocolVersion = negotiateProtocolVersion(params.protocolVersion);
            sendJsonRpcResult(res, rpcId, {
              protocolVersion,
              capabilities: {
                tools: {
                  listChanged: false,
                },
              },
              serverInfo: {
                name: 'agent-docs-distiller',
                title: 'Agent Docs Distiller (PPE + x402 MCP)',
                version: ACTOR_VERSION,
              },
            });
            return;
          }

          case 'ping': {
            sendJsonRpcResult(res, rpcId, {});
            return;
          }

          case 'resources/list': {
            sendJsonRpcResult(res, rpcId, { resources: [] });
            return;
          }

          case 'prompts/list': {
            sendJsonRpcResult(res, rpcId, { prompts: [] });
            return;
          }

          case 'tools/list': {
            sendJsonRpcResult(res, rpcId, { tools: STANDBY_MCP_TOOLS });
            return;
          }

          case 'tools/call': {
            const toolName = params.name;
            if (typeof toolName !== 'string' || !toolName) {
              sendJsonRpcError(res, 200, rpcId, -32602, 'Invalid params: Missing tool name');
              return;
            }

            const rawArgs =
              params.arguments === undefined
                ? {}
                : params.arguments &&
                    typeof params.arguments === 'object' &&
                    !Array.isArray(params.arguments)
                  ? params.arguments
                  : null;

            if (rawArgs === null) {
              sendJsonRpcError(res, 200, rpcId, -32602, 'Invalid params: arguments must be an object');
              return;
            }

            if (toolName === 'distill_docs') {
              const parsedArgs = DistillDocsToolArgsSchema.safeParse(rawArgs);
              if (!parsedArgs.success) {
                sendJsonRpcError(
                  res,
                  200,
                  rpcId,
                  -32602,
                  `Invalid params for distill_docs: ${parsedArgs.error.issues.map((i) => i.message).join('; ')}`,
                );
                return;
              }

              // Isolated per-request in-memory collectors prevent concurrent Standby collisions
              const isolatedItems: Array<DistilledPage | PageErrorItem> = [];
              let isolatedSummary: RunSummary | undefined;
              let isolatedLlmsFullMarkdown = '';

              const { items, summary } = await runActor(parsedArgs.data, {
                fetchFn,
                guard,
                chargeClient,
                pushData: async (item) => {
                  isolatedItems.push(item);
                },
                setValue: async (key, value) => {
                  if (key === 'OUTPUT' && typeof value !== 'string') {
                    isolatedSummary = value;
                  }
                  if (key === 'LLMS_FULL.md' && typeof value === 'string') {
                    isolatedLlmsFullMarkdown = value;
                  }
                },
              });

              const payload = {
                items: isolatedItems.length > 0 ? isolatedItems : items,
                summary: isolatedSummary ?? summary,
                llmsFullMarkdown: isolatedLlmsFullMarkdown,
              };

              sendJsonRpcResult(res, rpcId, {
                content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
                structuredContent: payload,
                isError: summary.pagesProcessed === 0 && summary.pagesFailed > 0,
              });
              return;
            }

            if (toolName === 'discover_agent_specs') {
              const parsedArgs = DiscoverAgentSpecsToolArgsSchema.safeParse(rawArgs);
              if (!parsedArgs.success) {
                sendJsonRpcError(
                  res,
                  200,
                  rpcId,
                  -32602,
                  `Invalid params for discover_agent_specs: ${parsedArgs.error.issues.map((i) => i.message).join('; ')}`,
                );
                return;
              }

              const violation = await guard(parsedArgs.data.url);
              if (violation) {
                const errorPayload = {
                  url: parsedArgs.data.url,
                  error: `Blocked by SSRF policy (${violation}): ${parsedArgs.data.url}`,
                  specsDiscovered: 0,
                  specs: [],
                  charges: [],
                  totalChargedUsd: 0,
                };
                sendJsonRpcResult(res, rpcId, {
                  content: [{ type: 'text', text: JSON.stringify(errorPayload, null, 2) }],
                  structuredContent: errorPayload,
                  isError: true,
                });
                return;
              }

              const origin = new URL(parsedArgs.data.url).origin;
              const tracker = new ChargeTracker(chargeClient);
              const spendCapUsd =
                parsedArgs.data.maxTotalChargeUsd > 0
                  ? parsedArgs.data.maxTotalChargeUsd
                  : undefined;

              const canAfford = (nextPrice: number): boolean => {
                if (spendCapUsd === undefined) return true;
                return (
                  Number((tracker.getTotalChargedUsd() + nextPrice).toFixed(6)) <=
                  spendCapUsd + 1e-9
                );
              };

              if (canAfford(PPE_PRICES_USD['actor-start'])) {
                await tracker.safeCharge('actor-start', 1);
              }

              const maxAffordableSpecs =
                spendCapUsd === undefined
                  ? Number.POSITIVE_INFINITY
                  : Math.max(
                      0,
                      Math.floor(
                        (Number((spendCapUsd - tracker.getTotalChargedUsd()).toFixed(6)) + 1e-9) /
                          PPE_PRICES_USD['spec-discovered'],
                      ),
                    );

              const discoveredRaw =
                maxAffordableSpecs > 0
                  ? await discoverSpecsForOrigin(
                      origin,
                      [],
                      fetchFn,
                      parsedArgs.data.requestTimeoutMs,
                      guard,
                    )
                  : [];

              const specs = Number.isFinite(maxAffordableSpecs)
                ? discoveredRaw.slice(0, maxAffordableSpecs)
                : discoveredRaw;

              if (specs.length > 0) {
                await tracker.safeCharge('spec-discovered', specs.length);
              }

              const payload = {
                url: parsedArgs.data.url,
                origin,
                specsDiscovered: specs.length,
                specs,
                charges: tracker.getRecords(),
                totalChargedUsd: tracker.getTotalChargedUsd(),
              };

              sendJsonRpcResult(res, rpcId, {
                content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
                structuredContent: payload,
                isError: false,
              });
              return;
            }

            sendJsonRpcError(res, 200, rpcId, -32602, `Unknown tool: ${toolName}`);
            return;
          }

          default: {
            sendJsonRpcError(res, 200, rpcId, -32601, `Method not found: ${rpcMethod}`);
            return;
          }
        }
      }

      sendJson(res, 404, {
        error: 'Not Found',
        mcpEndpoint: '/mcp',
      });
    } catch (err) {
      if (!res.headersSent) {
        sendJsonRpcError(
          res,
          500,
          null,
          -32603,
          err instanceof Error ? err.message : 'Internal server error',
        );
      } else {
        res.end();
      }
    }
  });
}

/**
 * Starts the Standby HTTP + Streamable MCP server on ACTOR_WEB_SERVER_PORT / APIFY_CONTAINER_PORT / 4321.
 */
export async function startStandbyServer(deps: StandbyDeps = {}): Promise<StandbyServerHandle> {
  const requestedPort =
    deps.port ??
    Number(process.env.ACTOR_WEB_SERVER_PORT || process.env.APIFY_CONTAINER_PORT || 4321);

  const server = createStandbyServer(deps);

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(requestedPort);
  });

  const addr = server.address() as AddressInfo | null;
  const actualPort = addr && typeof addr === 'object' ? addr.port : requestedPort;

  return {
    server,
    port: actualPort,
    url: `http://127.0.0.1:${actualPort}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        if (!server.listening) {
          resolve();
          return;
        }
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
