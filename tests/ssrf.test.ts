import { describe, expect, it, vi } from 'vitest';
import { runActor } from '../src/actor.js';
import { discoverSpecsForOrigin, type FetchLike } from '../src/discovery.js';
import { isPrivateIp, safeFetch, SsrfBlockedError, ssrfViolation } from '../src/ssrf.js';
import type { PageErrorItem } from '../src/types.js';

describe('SSRF protection (ssrfViolation & isPrivateIp)', () => {
  it.each([
    // Loopback & localhost
    'http://localhost/',
    'http://localhost:3000/docs',
    'http://localhost./',
    'http://sub.localhost/docs',
    'http://service.local/',
    'http://metadata.google.internal/computeMetadata/v1/',
    'http://127.0.0.1/',
    'http://127.0.0.1:8080/admin',
    'http://127.255.255.254/',
    // Obfuscated loopback (hex / decimal)
    'http://0x7f000001/',
    'http://2130706433/',
    // Unspecified 0.0.0.0/8
    'http://0.0.0.0/',
    'http://0.1.2.3/',
    // RFC 1918 private networks
    'http://10.0.0.1/',
    'http://10.255.255.255/',
    'http://172.16.0.1/',
    'http://172.24.10.5/',
    'http://172.31.255.255/',
    'http://192.168.0.1/',
    'http://192.168.255.254/',
    // Link-local & cloud metadata
    'http://169.254.169.254/latest/meta-data/',
    'http://169.254.0.1/',
    // IPv6 loopback, unspecified, ULA (fc00::/7), link-local (fe80::/10)
    'http://[::1]/',
    'http://[0:0:0:0:0:0:0:1]/',
    'http://[::]/',
    'http://[fc00::1]/',
    'http://[fd12:3456:789a::1]/',
    'http://[fdff::1]/',
    'http://[fe80::1]/',
    'http://[febf::1]/',
    // IPv4-mapped IPv6
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:169.254.169.254]/',
    'http://[::ffff:10.0.0.1]/',
    'http://[::ffff:7f00:1]/',
    // Non-HTTP(S) schemes
    'file:///etc/passwd',
    'ftp://example.com/archive.zip',
    'javascript:alert(1)',
    'data:text/html,<h1>hi</h1>',
    'gopher://127.0.0.1:6379/',
    // Credentials & single-label internal hosts
    'https://user:pass@docs.example.com/',
    'http://intranet/secret',
    'http://metadata/',
  ])('blocks unsafe target: %s', (rawUrl) => {
    expect(ssrfViolation(rawUrl)).not.toBeNull();
  });

  it.each([
    'https://docs.apify.com/platform/actors',
    'https://example.com/docs',
    'http://172.15.255.255/',
    'http://172.32.0.1/',
    'http://192.167.1.1/',
    'http://192.169.1.1/',
    'http://8.8.8.8/',
    'http://[2606:4700:4700::1111]/',
  ])('allows public target: %s', (rawUrl) => {
    expect(ssrfViolation(rawUrl)).toBeNull();
  });

  it('accurately classifies private vs public IPs in isPrivateIp', () => {
    expect(isPrivateIp('127.0.0.1')).toBe(true);
    expect(isPrivateIp('10.1.2.3')).toBe(true);
    expect(isPrivateIp('172.16.0.1')).toBe(true);
    expect(isPrivateIp('192.168.1.1')).toBe(true);
    expect(isPrivateIp('169.254.169.254')).toBe(true);
    expect(isPrivateIp('0.0.0.0')).toBe(true);
    expect(isPrivateIp('::1')).toBe(true);
    expect(isPrivateIp('fc00::1')).toBe(true);
    expect(isPrivateIp('fd00::1')).toBe(true);
    expect(isPrivateIp('fe80::1')).toBe(true);
    expect(isPrivateIp('::ffff:127.0.0.1')).toBe(true);

    expect(isPrivateIp('1.1.1.1')).toBe(false);
    expect(isPrivateIp('172.32.0.1')).toBe(false);
    expect(isPrivateIp('2606:4700:4700::1111')).toBe(false);
  });
});

describe('SSRF redirect & Actor integration protection', () => {
  it('follows safe public redirects and returns the final body', async () => {
    const calls: string[] = [];
    const mockFetch: FetchLike = async (url, init) => {
      calls.push(url);
      expect(init?.redirect).toBe('manual');
      if (url === 'https://docs.example.com/old') {
        return {
          ok: false,
          status: 301,
          headers: new Headers({ location: '/new' }),
          text: async () => '',
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () => '<html><body><main><h1>New Docs</h1></main></body></html>',
      };
    };

    const res = await safeFetch('https://docs.example.com/old', mockFetch, 5000);
    expect(res.ok).toBe(true);
    expect(res.finalUrl).toBe('https://docs.example.com/new');
    expect(calls).toEqual([
      'https://docs.example.com/old',
      'https://docs.example.com/new',
    ]);
  });

  it.each([
    'http://169.254.169.254/latest/meta-data/',
    'http://127.0.0.1:8080/internal',
    'http://localhost/admin',
    'http://[::1]/secret',
    'http://[fc00::1]/private',
    'http://[fe80::1]/link-local',
    'file:///etc/passwd',
  ])('blocks HTTP 302 redirect to %s without fetching the redirect target', async (evilTarget) => {
    const calls: string[] = [];
    const mockFetch: FetchLike = async (url) => {
      calls.push(url);
      return {
        ok: false,
        status: 302,
        headers: new Headers({ location: evilTarget }),
        text: async () => '',
      };
    };

    await expect(
      safeFetch('https://public.example.com/redirect', mockFetch, 5000),
    ).rejects.toBeInstanceOf(SsrfBlockedError);
    expect(calls).toEqual(['https://public.example.com/redirect']);
  });

  it('rejects redirect loops exceeding maxRedirects', async () => {
    const mockFetch: FetchLike = async (url) => ({
      ok: false,
      status: 302,
      headers: new Headers({ location: url }),
      text: async () => '',
    });

    await expect(
      safeFetch('https://public.example.com/loop', mockFetch, 5000, ssrfViolation, 2),
    ).rejects.toThrow(/Too many redirects/);
  });

  it('blocks private seed URLs in runActor with zero network calls and zero page-distilled charges', async () => {
    const fetchSpy = vi.fn<FetchLike>(async () => ({
      ok: true,
      status: 200,
      text: async () => '<html><body>should never be fetched</body></html>',
    }));
    const chargeSpy = vi.fn(async () => ({}));

    const { items, summary } = await runActor(
      {
        urls: [
          'http://127.0.0.1:8080/admin',
          'http://169.254.169.254/latest/meta-data/',
          'http://10.0.0.5/internal',
          'http://[::1]/secret',
        ],
        sitemapSeed: true,
        discoverSpecs: true,
      },
      {
        fetchFn: fetchSpy,
        chargeClient: { charge: chargeSpy },
        pushData: async () => {},
        setValue: async () => {},
      },
    );

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(summary.pagesProcessed).toBe(0);
    expect(summary.pagesFailed).toBe(4);
    expect(summary.specsDiscovered).toBe(0);
    expect(summary.totalChargedUsd).toBe(0.002); // actor-start only
    expect(chargeSpy).toHaveBeenCalledTimes(1);
    expect(chargeSpy).toHaveBeenCalledWith({ eventName: 'actor-start', count: 1 });
    for (const item of items as PageErrorItem[]) {
      expect(item.error).toMatch(/Blocked by SSRF policy/);
    }
  });

  it('blocks SSRF redirects in runActor without charging page-distilled', async () => {
    const called: string[] = [];
    const redirectFetch: FetchLike = async (url) => {
      called.push(url);
      if (url === 'https://public.example.com/bounce') {
        return {
          ok: false,
          status: 302,
          headers: new Headers({ location: 'http://169.254.169.254/latest/meta-data/' }),
          text: async () => '',
        };
      }
      return { ok: false, status: 404, text: async () => 'Not Found' };
    };

    const { items, summary } = await runActor(
      {
        urls: ['https://public.example.com/bounce'],
        sitemapSeed: false,
        discoverSpecs: false,
      },
      {
        fetchFn: redirectFetch,
        chargeClient: { charge: async () => ({}) },
        pushData: async () => {},
        setValue: async () => {},
      },
    );

    expect(called).toEqual(['https://public.example.com/bounce']);
    expect(summary.pagesProcessed).toBe(0);
    expect(summary.pagesFailed).toBe(1);
    expect(summary.totalChargedUsd).toBe(0.002);
    expect((items[0] as PageErrorItem).error).toMatch(/Blocked by SSRF policy/);
  });

  it('never fetches SSRF candidate spec URLs extracted from untrusted HTML', async () => {
    const called: string[] = [];
    const mockFetch: FetchLike = async (url) => {
      called.push(url);
      return { ok: false, status: 404, text: async () => 'Not Found' };
    };

    await discoverSpecsForOrigin(
      'https://public.example.com',
      [
        'http://169.254.169.254/openapi.json',
        'http://127.0.0.1:8080/openapi.json',
        'http://[::1]/llms.txt',
      ],
      mockFetch,
      5000,
    );

    expect(called.some((u) => u.includes('169.254.169.254'))).toBe(false);
    expect(called.some((u) => u.includes('127.0.0.1'))).toBe(false);
    expect(called.some((u) => u.includes('[::1]'))).toBe(false);
  });
});
