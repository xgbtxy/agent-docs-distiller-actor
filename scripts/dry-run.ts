import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runActor } from '../src/actor.js';
import type { FetchLike } from '../src/discovery.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixturesDir = resolve(__dirname, '../fixtures');

const fixtureMap: Record<string, { status: number; body: string }> = {
  'https://docs.acme-agent.test/docs/api': {
    status: 200,
    body: readFileSync(resolve(fixturesDir, 'sample-docs.html'), 'utf-8'),
  },
  'https://docs.acme-agent.test/docs/auth': {
    status: 200,
    body: readFileSync(resolve(fixturesDir, 'sample-auth.html'), 'utf-8'),
  },
  'https://docs.acme-agent.test/llms.txt': {
    status: 200,
    body: readFileSync(resolve(fixturesDir, 'llms.txt'), 'utf-8'),
  },
  'https://docs.acme-agent.test/openapi.json': {
    status: 200,
    body: readFileSync(resolve(fixturesDir, 'openapi.json'), 'utf-8'),
  },
};

const fixtureFetch: FetchLike = async (url) => {
  const entry = fixtureMap[url];
  if (!entry) {
    return {
      ok: false,
      status: 404,
      text: async () => 'Not Found',
    };
  }
  return {
    ok: entry.status >= 200 && entry.status < 300,
    status: entry.status,
    text: async () => entry.body,
  };
};

async function main() {
  const pushed: unknown[] = [];
  let savedOutput: unknown = null;
  let savedLlmsFull: string | null = null;

  const { items, summary } = await runActor(
    {
      urls: ['https://docs.acme-agent.test/docs/api'],
      maxPages: 5,
      followDocLinks: true,
      sitemapSeed: true,
      discoverSpecs: true,
      extractTables: true,
      includeLinks: true,
    },
    {
      fetchFn: fixtureFetch,
      chargeClient: { charge: async () => ({}) },
      pushData: async (item) => {
        pushed.push(item);
      },
      setValue: async (key, value) => {
        if (key === 'OUTPUT') savedOutput = value;
        if (key === 'LLMS_FULL.md' && typeof value === 'string') savedLlmsFull = value;
      },
    },
  );

  console.log('=== DRY-RUN DATASET ITEMS ===');
  console.log(JSON.stringify(items, null, 2));
  console.log('\n=== DRY-RUN SUMMARY ===');
  console.log(JSON.stringify(savedOutput ?? summary, null, 2));
  console.log(`\n=== DRY-RUN LLMS_FULL.md (${savedLlmsFull?.length ?? 0} chars) ===`);
  if (savedLlmsFull) {
    console.log(savedLlmsFull.split('\n').slice(0, 15).join('\n'));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
