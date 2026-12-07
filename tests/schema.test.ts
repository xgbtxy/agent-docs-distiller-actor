import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PPE_PRICES_USD } from '../src/charging.js';
import { ActorInputSchema } from '../src/types.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const readJson = (rel: string) => JSON.parse(readFileSync(resolve(rootDir, rel), 'utf-8'));

describe('Apify metadata & schema compliance', () => {
  it('validates actor.json references, Standby MCP settings, and memory bounds', () => {
    const actor = readJson('.actor/actor.json');
    expect(actor.actorSpecification).toBe(1);
    expect(actor.name).toBe('agent-docs-distiller');
    expect(actor.version).toBe('1.1');
    expect(actor.title.length).toBeLessThanOrEqual(65);
    expect(actor.usesStandbyMode).toBe(true);
    expect(actor.webServerMcpPath).toBe('/mcp');
    expect(actor.minMemoryMbytes).toBeGreaterThanOrEqual(128);
    expect(actor.maxMemoryMbytes).toBeLessThanOrEqual(512);
    expect(actor.input).toBe('./input_schema.json');
    expect(actor.output).toBe('./output_schema.json');
    expect(actor.storages?.dataset).toBe('./dataset_schema.json');
    expect(actor.dockerfile).toBe('../Dockerfile');
    expect(actor.readme).toBe('../README.md');
  });

  it('matches pay_per_event.json object keys and USD prices 1:1 with PPE_PRICES_USD', () => {
    const ppe = readJson('.actor/pay_per_event.json');
    expect(Array.isArray(ppe)).toBe(false);
    expect(Object.keys(ppe).sort()).toEqual(Object.keys(PPE_PRICES_USD).sort());
    for (const [eventName, priceUsd] of Object.entries(PPE_PRICES_USD)) {
      expect(ppe[eventName]).toBeDefined();
      expect(ppe[eventName].eventTitle).toBeTruthy();
      expect(ppe[eventName].eventDescription).toBeTruthy();
      expect(ppe[eventName].eventPriceUsd).toBe(priceUsd);
    }
  });

  it('uses valid JSON Schema object structure for dataset_schema.json fields', () => {
    const ds = readJson('.actor/dataset_schema.json');
    expect(ds.actorSpecification).toBe(1);
    expect(ds.fields.type).toBe('object');
    expect(ds.fields.properties).toBeDefined();
    expect(ds.fields.properties.url.type).toBe('string');
    expect(ds.fields.properties.markdown.type).toBe('string');
    expect(ds.fields.properties.discoveredSpecs.type).toBe('array');
    expect(ds.views?.overview?.transformation?.fields).toContain('url');
  });

  it('keeps input_schema.json properties in sync with ActorInputSchema and defines editors', () => {
    const inputSchema = readJson('.actor/input_schema.json');
    expect(inputSchema.schemaVersion).toBe(1);
    expect(inputSchema.required).toEqual(['urls']);
    expect(Object.keys(inputSchema.properties).sort()).toEqual(Object.keys(ActorInputSchema.shape).sort());
    for (const prop of Object.values<Record<string, unknown>>(inputSchema.properties)) {
      expect(prop.title).toBeTruthy();
      expect(prop.description).toBeTruthy();
      expect(prop.editor).toBeTruthy();
    }
    expect(Array.isArray(inputSchema.properties.urls.prefill)).toBe(true);
    expect(inputSchema.properties.urls.prefill.length).toBeGreaterThan(0);
  });

  it('uses valid output_schema.json templates and clean Dockerfile without lockfile-only npm ci', () => {
    const outputSchema = readJson('.actor/output_schema.json');
    expect(outputSchema.actorOutputSchemaVersion).toBe(1);
    expect(outputSchema.properties.distilledPages.template).toContain('apiDefaultDatasetUrl');
    expect(outputSchema.properties.llmsFullMarkdown.template).toContain('LLMS_FULL.md');

    const dockerfile = readFileSync(resolve(rootDir, 'Dockerfile'), 'utf-8');
    expect(dockerfile).toContain('FROM apify/actor-node:22');
    expect(dockerfile).toContain('WORKDIR /home/myuser');
    expect(dockerfile).toContain('--omit=dev');
    expect(dockerfile).not.toMatch(/\bnpm\s+ci\b/);
  });
});
