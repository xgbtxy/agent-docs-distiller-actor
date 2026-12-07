#!/usr/bin/env node
/**
 * Autonomous Agent x402 -> Apify AGI Prepaid Token -> Streamable HTTP MCP Client
 * Requires Node.js >= 20 (uses built-in fetch; zero external dependencies, zero stored secrets).
 *
 * 3-Step Machine-to-Machine Flow:
 *   1. Request an HTTP 402 challenge from Apify AGI:
 *      https://agi.apify.com/protocols/x402/prepaid-tokens?amount=1&currency=usd
 *   2. Redeem an externally signed x402 USDC payment payload (e.g. from `awal` / `mcpc` wallet signer)
 *      for a temporary, spend-capped Apify Bearer token.
 *   3. Connect to `xgbtxy/agent-docs-distiller` over Streamable HTTP MCP:
 *      - Direct Standby MCP: https://xgbtxy--agent-docs-distiller.apify.actor/mcp
 *      - Apify Hosted MCP:   https://mcp.apify.com?tools=xgbtxy/agent-docs-distiller
 *
 * Usage:
 *   # Dry-run protocol walkthrough (no live spend):
 *   node examples/x402-apify-mcp-client.mjs --dry-run
 *
 *   # Live call using an existing or x402-minted spend-capped Bearer token:
 *   APIFY_TOKEN="<PREPAID_OR_APIFY_TOKEN>" node examples/x402-apify-mcp-client.mjs
 *
 *   # Live x402 redemption using a pre-signed x402 header produced by an external wallet tool:
 *   X402_PAYMENT_SIGNATURE="<SIGNED_X402_HEADER>" node examples/x402-apify-mcp-client.mjs
 */

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const AGI_PREPAID_URL =
  process.env.APIFY_X402_PREPAID_URL ||
  'https://agi.apify.com/protocols/x402/prepaid-tokens?amount=1&currency=usd';

const STANDBY_MCP_URL = 'https://xgbtxy--agent-docs-distiller.apify.actor/mcp';
const APIFY_HOSTED_MCP_URL = 'https://mcp.apify.com?tools=xgbtxy/agent-docs-distiller';

const MCP_ENDPOINT = process.env.MCP_URL || STANDBY_MCP_URL;
const TARGET_DOC_URL = process.env.TARGET_URL || 'https://docs.apify.com/platform/actors/running/standby';

/**
 * Step 1: Request HTTP 402 Payment Required challenge from Apify AGI.
 */
export async function requestX402Challenge(prepaidUrl = AGI_PREPAID_URL) {
  const res = await fetch(prepaidUrl, {
    method: 'POST',
    headers: { Accept: 'application/json' },
  });

  const paymentRequiredHeader =
    res.headers.get('payment-required') || res.headers.get('x-payment-required');
  const rawBody = await res.text();
  let challengeBody = null;
  try {
    challengeBody = rawBody ? JSON.parse(rawBody) : null;
  } catch {
    challengeBody = { raw: rawBody };
  }

  return {
    status: res.status,
    paymentRequiredHeader,
    challengeBody,
  };
}

/**
 * Step 2: Redeem a signed x402 payment header for a spend-capped Apify Bearer token.
 * Note: Signing is performed outside this process by an agentic wallet (`awal` / `mcpc`);
 * private keys are never loaded or stored here.
 */
export async function redeemX402PrepaidToken({
  prepaidUrl = AGI_PREPAID_URL,
  paymentSignature,
  headerName = 'PAYMENT-SIGNATURE',
}) {
  const res = await fetch(prepaidUrl, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      [headerName]: paymentSignature,
    },
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`x402 token redemption failed (HTTP ${res.status}): ${errText}`);
  }

  const data = await res.json();
  const bearerToken = data.token || data.apiToken || data.accessToken;
  if (!bearerToken) {
    throw new Error('Apify AGI response did not contain a prepaid Bearer token field.');
  }
  return { bearerToken, metadata: data };
}

/**
 * Step 3: Perform Streamable HTTP MCP handshake (`initialize` + `notifications/initialized`)
 * and invoke `distill_docs` with an explicit `maxTotalChargeUsd` spend cap.
 */
export async function callDistillerOverMcp({
  mcpUrl = MCP_ENDPOINT,
  bearerToken,
  urls = [TARGET_DOC_URL],
  maxPages = 2,
  maxTotalChargeUsd = 0.05,
}) {
  const baseHeaders = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    ...(bearerToken ? { Authorization: `Bearer ${bearerToken}` } : {}),
  };

  // 3a. initialize
  const initRes = await fetch(mcpUrl, {
    method: 'POST',
    headers: baseHeaders,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'x402-autonomous-agent', version: '1.1.0' },
      },
    }),
  });
  if (!initRes.ok) {
    throw new Error(`MCP initialize failed (HTTP ${initRes.status}): ${await initRes.text()}`);
  }
  const sessionId = initRes.headers.get('mcp-session-id');
  const sessionHeaders = sessionId
    ? { ...baseHeaders, 'Mcp-Session-Id': sessionId }
    : baseHeaders;
  const initPayload = await initRes.json();

  // 3b. notifications/initialized (expects HTTP 202 Accepted)
  await fetch(mcpUrl, {
    method: 'POST',
    headers: sessionHeaders,
    body: JSON.stringify({
      jsonrpc: '2.0',
      method: 'notifications/initialized',
    }),
  });

  // 3c. tools/call -> distill_docs (orxgbtxy-agent-docs-distiller via mcp.apify.com)
  const isHostedGateway = mcpUrl.includes('mcp.apify.com');
  const toolName = isHostedGateway ? 'xgbtxy-slash-agent-docs-distiller' : 'distill_docs';

  const callRes = await fetch(mcpUrl, {
    method: 'POST',
    headers: sessionHeaders,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: toolName,
        arguments: {
          urls,
          maxPages,
          sitemapSeed: false,
          discoverSpecs: true,
          maxTotalChargeUsd,
        },
      },
    }),
  });

  if (!callRes.ok) {
    throw new Error(`MCP tools/call failed (HTTP ${callRes.status}): ${await callRes.text()}`);
  }

  return {
    serverInfo: initPayload?.result?.serverInfo,
    toolResponse: await callRes.json(),
  };
}

async function main() {
  const isDryRun = process.argv.includes('--dry-run');

  if (isDryRun) {
    console.log(
      JSON.stringify(
        {
          flow: 'x402 -> Apify AGI Prepaid Token -> Streamable HTTP MCP',
          step1_x402ChallengeUrl: AGI_PREPAID_URL,
          step2_redemptionHeader: 'PAYMENT-SIGNATURE (signed off-process via awal / mcpc)',
          step3_mcpTargets: {
            standbyDirect: STANDBY_MCP_URL,
            apifyHostedGateway: APIFY_HOSTED_MCP_URL,
          },
          sampleToolCall: {
            name: 'distill_docs',
            arguments: {
              urls: [TARGET_DOC_URL],
              maxPages: 2,
              discoverSpecs: true,
              maxTotalChargeUsd: 0.05,
            },
          },
        },
        null,
        2,
      ),
    );
    return;
  }

  let bearerToken = process.env.APIFY_TOKEN || '';

  if (!bearerToken && process.env.X402_PAYMENT_SIGNATURE) {
    console.log('[1/3] Requesting HTTP 402 challenge from Apify AGI...');
    const challenge = await requestX402Challenge();
    console.log(`      Received HTTP ${challenge.status} challenge.`);

    console.log('[2/3] Redeeming signed x402 payment payload for spend-capped Apify token...');
    const redeemed = await redeemX402PrepaidToken({
      paymentSignature: process.env.X402_PAYMENT_SIGNATURE,
    });
    bearerToken = redeemed.bearerToken;
    console.log('      Spend-capped prepaid Bearer token acquired.');
  } else if (!bearerToken) {
    console.log('[1/3] No APIFY_TOKEN or X402_PAYMENT_SIGNATURE set; probing HTTP 402 challenge...');
    const challenge = await requestX402Challenge();
    console.log(
      JSON.stringify(
        {
          message:
            'Pass --dry-run, set APIFY_TOKEN, or sign the HTTP 402 challenge via `awal` / `mcpc` and set X402_PAYMENT_SIGNATURE.',
          agiChallengeStatus: challenge.status,
          hasPaymentRequiredHeader: Boolean(challenge.paymentRequiredHeader),
          standbyMcpUrl: STANDBY_MCP_URL,
          apifyHostedMcpUrl: APIFY_HOSTED_MCP_URL,
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log(`[3/3] Calling ${MCP_ENDPOINT} via Streamable HTTP MCP...`);
  const result = await callDistillerOverMcp({ bearerToken });
  console.log(JSON.stringify(result, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
