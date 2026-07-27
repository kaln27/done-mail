import { afterEach, describe, expect, it, vi } from 'vitest';
import { CloudflareService } from './cloudflare';

function cloudflareResponse(result: unknown) {
  return Response.json({ success: true, result });
}

describe('CloudflareService', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('统一返回 workers.dev、自定义域名和路由入口', async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const path = new URL(String(url)).pathname;

      if (path === '/client/v4/accounts/account_1/workers/subdomain') {
        return cloudflareResponse({ subdomain: 'owner-name' });
      }
      if (path === '/client/v4/accounts/account_1/workers/scripts/done-mail/subdomain') {
        return cloudflareResponse({ enabled: true, previews_enabled: true });
      }
      if (path === '/client/v4/accounts/account_1/workers/domains') {
        return cloudflareResponse([
          { hostname: 'mail.example.com', service: 'done-mail' },
          { hostname: 'other.example.com', service: 'other-worker' }
        ]);
      }
      if (path === '/client/v4/accounts/account_1/workers/scripts') {
        return cloudflareResponse([
          {
            id: 'done-mail',
            routes: [
              { pattern: 'route.example.com/*', script: 'done-mail' },
              { pattern: 'ignored.example.com/*', script: 'other-worker' }
            ]
          }
        ]);
      }

      return Response.json({ success: false, errors: [{ message: `Unexpected path: ${path}` }] }, { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const service = CloudflareService.fromToken('cf-token', 'account_1');
    await expect(service.getWorkerEntryOrigins('account_1', 'done-mail')).resolves.toEqual([
      { label: 'done-mail.owner-name.workers.dev', value: 'https://done-mail.owner-name.workers.dev', source: 'workers_dev' },
      { label: 'mail.example.com', value: 'https://mail.example.com', source: 'custom_domain' },
      { label: 'route.example.com', value: 'https://route.example.com', source: 'route' }
    ]);
  });

  it('支持撤销 Email Routing 和精确删除子域 DNS', async () => {
    const requests: Array<{ path: string; method: string; body: string }> = [];
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const parsed = new URL(String(url));
      const method = String(init?.method || 'GET');
      requests.push({ path: `${parsed.pathname}${parsed.search}`, method, body: String(init?.body || '') });

      if (method === 'GET' && parsed.pathname.endsWith('/email/routing/dns')) {
        return cloudflareResponse({
          errors: [
            {
              code: 'missing',
              missing: { type: 'MX', name: 'mail.example.com', content: 'route1.mx.cloudflare.net', priority: 10 }
            }
          ]
        });
      }
      if (method === 'GET' && parsed.pathname.endsWith('/dns_records')) {
        return cloudflareResponse([
          { id: 'dns_1', type: 'MX', name: 'mail.example.com', content: 'route1.mx.cloudflare.net', priority: 10 }
        ]);
      }
      if (method === 'PATCH' && parsed.pathname.endsWith('/email/routing/dns')) {
        return cloudflareResponse({ enabled: true, name: 'mail.example.com' });
      }
      if (method === 'DELETE' && parsed.pathname.endsWith('/email/routing/dns')) {
        return cloudflareResponse([]);
      }
      if (method === 'DELETE' && parsed.pathname.endsWith('/dns_records/dns_1')) {
        return cloudflareResponse({ id: 'dns_1' });
      }
      return Response.json({ success: false, errors: [{ message: 'Unexpected request' }] }, { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const service = CloudflareService.fromToken('cf-token', 'account_1');
    await expect(service.getEmailRoutingDnsStatus('zone_1', 'mail.example.com')).resolves.toMatchObject({
      records: [{ type: 'MX', name: 'mail.example.com' }]
    });
    await service.unlockEmailRoutingDns('zone_1', 'mail.example.com');
    await expect(service.listDnsRecordsByName('zone_1', 'mail.example.com')).resolves.toHaveLength(1);
    await service.deleteDnsRecord('zone_1', 'dns_1');
    await service.disableEmailRouting('zone_1');

    expect(requests).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: expect.stringContaining('/zones/zone_1/email/routing/dns?subdomain=mail.example.com'),
          method: 'GET'
        }),
        expect.objectContaining({ path: '/client/v4/zones/zone_1/email/routing/dns', method: 'PATCH' }),
        expect.objectContaining({
          path: expect.stringContaining('/zones/zone_1/dns_records?name.exact=mail.example.com'),
          method: 'GET'
        }),
        expect.objectContaining({ path: '/client/v4/zones/zone_1/dns_records/dns_1', method: 'DELETE' }),
        expect.objectContaining({ path: '/client/v4/zones/zone_1/email/routing/dns', method: 'DELETE' })
      ])
    );
  });
});
