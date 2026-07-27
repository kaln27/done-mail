import { CloudflareService, type EmailRoutingDnsRecord } from './cloudflare';
import { getConfiguredCloudflare, getDomainById, hasWorkerAction } from './domain-common';
import { logSystemEvent } from './http/logs';
import type { DomainRecord, Env } from './types';

export interface DomainRemovalResult {
  id: string;
  domain: string;
  removed: number;
  cloudflare: {
    catchallDisabled: boolean;
    emailRoutingDisabled: boolean;
    dnsRecordsDeleted: number;
  };
}

function normalizedDnsValue(value: unknown) {
  return String(value || '').trim().replace(/\.$/, '').toLowerCase();
}

function sameDnsRecord(actual: EmailRoutingDnsRecord, expected: EmailRoutingDnsRecord) {
  if (String(actual.type || '').toUpperCase() !== String(expected.type || '').toUpperCase()) return false;
  if (normalizedDnsValue(actual.name) !== normalizedDnsValue(expected.name)) return false;
  if (normalizedDnsValue(actual.content || actual.value) !== normalizedDnsValue(expected.content || expected.value)) return false;
  if (String(actual.type || '').toUpperCase() === 'MX' && expected.priority !== undefined) {
    return Number(actual.priority) === Number(expected.priority);
  }
  return true;
}

function knownCloudflareEmailDnsRecord(record: EmailRoutingDnsRecord, domain: string) {
  if (normalizedDnsValue(record.name) !== normalizedDnsValue(domain)) return false;
  const type = String(record.type || '').toUpperCase();
  const content = normalizedDnsValue(record.content || record.value);
  if (type === 'MX') return /^route[1-3]\.mx\.cloudflare\.net$/.test(content);
  if (type === 'TXT') return content.includes('include:_spf.mx.cloudflare.net');
  return false;
}

async function teardownSubdomain(service: CloudflareService, record: DomainRecord) {
  const status = await service.getEmailRoutingDnsStatus(record.zone_id, record.name);
  await service.unlockEmailRoutingDns(record.zone_id, record.name);
  const current = await service.listDnsRecordsByName(record.zone_id, record.name);
  const targets = current.filter(
    (candidate) =>
      candidate.id &&
      (status.records.some((expected) => sameDnsRecord(candidate, expected)) ||
        knownCloudflareEmailDnsRecord(candidate, record.name))
  );

  await Promise.all(targets.map((target) => service.deleteDnsRecord(record.zone_id, String(target.id))));
  return targets.length;
}

async function teardownRootDomain(service: CloudflareService, record: DomainRecord, workerName: string) {
  let catchallDisabled = false;
  const catchAll = await service.getCatchAll(record.zone_id);
  if (catchAll.enabled === true && hasWorkerAction(catchAll, workerName)) {
    await service.disableCatchAll(record.zone_id, catchAll);
    catchallDisabled = true;
  }

  const routing = await service.getEmailRoutingStatus(record.zone_id);
  const routingStatus = String(routing.status || '').toLowerCase();
  const routingEnabled =
    routing.enabled === true ||
    ['ready', 'misconfigured', 'misconfigured/locked', 'unlocked'].includes(routingStatus);
  if (routingEnabled) {
    await service.disableEmailRouting(record.zone_id);
  }

  return {
    catchallDisabled,
    emailRoutingDisabled: routingEnabled
  };
}

export async function teardownDomainCloudflare(service: CloudflareService, record: DomainRecord, workerName: string) {
  if (record.is_subdomain === 1) {
    return {
      catchallDisabled: false,
      emailRoutingDisabled: false,
      dnsRecordsDeleted: await teardownSubdomain(service, record)
    };
  }

  const root = await teardownRootDomain(service, record, workerName);
  return {
    ...root,
    dnsRecordsDeleted: 0
  };
}

export async function removeDomainWithCloudflare(env: Env, id: string): Promise<DomainRemovalResult> {
  const record = await getDomainById(env, id);
  if (!record) throw new Error('域名不存在');
  if (record.setup_status === 'configuring') throw new Error('域名正在配置，请稍后再移除');

  const { config, service } = await getConfiguredCloudflare(env);
  const cloudflare = await teardownDomainCloudflare(service, record, config.workerName);
  const result =
    record.is_subdomain === 1
      ? await env.DB.prepare(`DELETE FROM domains WHERE id = ?`).bind(id).run()
      : await env.DB.prepare(`DELETE FROM domains WHERE id = ? OR parent_domain_id = ?`).bind(id, id).run();
  const removed = Number(result.meta.changes || 0);

  await logSystemEvent(
    env,
    'domain',
    record.name,
    'remove',
    'success',
    record.is_subdomain === 1
      ? `已撤销子域邮件路由 DNS 并移除本地记录，删除 DNS ${cloudflare.dnsRecordsDeleted} 条`
      : `已停用 Cloudflare Email Routing 并移除本地记录，共移除 ${removed} 条`
  ).catch((error) => console.error('记录域名移除日志失败', error));

  return {
    id,
    domain: record.name,
    removed,
    cloudflare
  };
}
