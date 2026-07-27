import { describe, expect, it, vi } from 'vitest';
import type { CloudflareService } from './cloudflare';
import { teardownDomainCloudflare } from './domain-remove';
import type { DomainRecord } from './types';

function domainRecord(input: Partial<DomainRecord> = {}): DomainRecord {
  return {
    id: input.id || 'domain_1',
    zone_id: input.zone_id || 'zone_1',
    zone_name: input.zone_name || 'example.com',
    name: input.name || 'example.com',
    parent_domain_id: input.parent_domain_id || null,
    is_subdomain: input.is_subdomain || 0,
    setup_status: input.setup_status || 'ready',
    email_routing_enabled: input.email_routing_enabled ?? 1,
    dns_configured: input.dns_configured ?? 1,
    catchall_enabled: input.catchall_enabled ?? 1,
    worker_action_enabled: input.worker_action_enabled ?? 1,
    last_checked_at: input.last_checked_at || null,
    last_error: input.last_error || null,
    created_at: input.created_at || '',
    updated_at: input.updated_at || ''
  };
}

describe('domain Cloudflare teardown', () => {
  it('主域名先禁用属于当前 Worker 的 Catch-all，再停用 Email Routing', async () => {
    const service = {
      getCatchAll: vi.fn(async () => ({
        enabled: true,
        actions: [{ type: 'worker', value: ['done-mail'] }],
        matchers: [{ type: 'all' }]
      })),
      disableCatchAll: vi.fn(async () => ({})),
      getEmailRoutingStatus: vi.fn(async () => ({ enabled: true, status: 'ready' })),
      disableEmailRouting: vi.fn(async () => [])
    } as unknown as CloudflareService;

    await expect(teardownDomainCloudflare(service, domainRecord(), 'done-mail')).resolves.toEqual({
      catchallDisabled: true,
      emailRoutingDisabled: true,
      dnsRecordsDeleted: 0
    });
    expect(service.disableCatchAll).toHaveBeenCalledOnce();
    expect(service.disableEmailRouting).toHaveBeenCalledWith('zone_1');
  });

  it('子域名只解锁并删除匹配的 Email Routing DNS', async () => {
    const service = {
      getEmailRoutingDnsStatus: vi.fn(async () => ({
        records: [
          { type: 'MX', name: 'mail.example.com', content: 'route1.mx.cloudflare.net', priority: 10 }
        ],
        errors: []
      })),
      unlockEmailRoutingDns: vi.fn(async () => ({})),
      listDnsRecordsByName: vi.fn(async () => [
        { id: 'dns_1', type: 'MX', name: 'mail.example.com', content: 'route1.mx.cloudflare.net', priority: 10 },
        { id: 'dns_2', type: 'TXT', name: 'mail.example.com', content: 'unrelated=value' }
      ]),
      deleteDnsRecord: vi.fn(async () => ({}))
    } as unknown as CloudflareService;

    await expect(
      teardownDomainCloudflare(
        service,
        domainRecord({
          id: 'sub_1',
          name: 'mail.example.com',
          parent_domain_id: 'domain_1',
          is_subdomain: 1
        }),
        'done-mail'
      )
    ).resolves.toEqual({
      catchallDisabled: false,
      emailRoutingDisabled: false,
      dnsRecordsDeleted: 1
    });
    expect(service.unlockEmailRoutingDns).toHaveBeenCalledWith('zone_1', 'mail.example.com');
    expect(service.deleteDnsRecord).toHaveBeenCalledWith('zone_1', 'dns_1');
    expect(service.deleteDnsRecord).not.toHaveBeenCalledWith('zone_1', 'dns_2');
  });
});
