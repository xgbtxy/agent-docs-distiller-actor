import { z } from 'zod';

export const ActorInputSchema = z.object({
  urls: z
    .array(
      z.string().url().refine(
        (val) => val.startsWith('http://') || val.startsWith('https://'),
        { message: 'Only http:// and https:// URLs are supported' },
      ),
    )
    .min(1, 'At least one target URL is required')
    .max(100, 'Maximum 100 seed URLs allowed'),
  maxPages: z.number().int().min(1).max(200).default(10),
  followDocLinks: z.boolean().default(false),
  sitemapSeed: z.boolean().default(true),
  discoverSpecs: z.boolean().default(true),
  extractTables: z.boolean().default(true),
  includeLinks: z.boolean().default(true),
  maxMarkdownChars: z.number().int().min(0).max(500000).default(50000),
  requestTimeoutMs: z.number().int().min(1000).max(60000).default(15000),
  maxTotalChargeUsd: z.number().min(0).max(100).default(0),
});

export type ActorInput = z.infer<typeof ActorInputSchema>;
export type RawActorInput = z.input<typeof ActorInputSchema>;

export interface HeadingItem {
  level: number;
  text: string;
}

export interface ExtractedTable {
  headers: string[];
  rows: Record<string, string>[];
}

export type SpecType = 'llms.txt' | 'llms-full.txt' | 'openapi';

export interface DiscoveredSpec {
  type: SpecType;
  url: string;
  title?: string;
  specVersion?: string;
  endpointCount?: number;
  linkCount?: number;
  summary: string;
}

export interface DistilledPage {
  url: string;
  statusCode: number;
  title: string;
  description: string;
  markdown: string;
  estimatedTokens: number;
  truncated: boolean;
  headings: HeadingItem[];
  tables: ExtractedTable[];
  links: string[];
  jsonLdTypes: string[];
  discoveredSpecs: DiscoveredSpec[];
  fetchedAt: string;
}

export interface PageErrorItem {
  url: string;
  error: string;
  statusCode?: number;
  fetchedAt: string;
}

export type ChargeEventName = 'actor-start' | 'page-distilled' | 'spec-discovered';

export interface ChargeRecord {
  eventName: ChargeEventName;
  count: number;
  unitPriceUsd: number;
  totalUsd: number;
  mode: 'apify' | 'local-fallback';
}

export interface RunSummary {
  pagesProcessed: number;
  pagesFailed: number;
  specsDiscovered: number;
  charges: ChargeRecord[];
  totalChargedUsd: number;
  finishedAt: string;
}
