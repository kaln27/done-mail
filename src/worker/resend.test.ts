import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearConfigCache } from './config';
import { sendMailWithResend } from './resend';
import type { Env } from './types';

function createEnv() {
  const statements: Array<{ sql: string; params: unknown[] }> = [];
  const batches: Array<Array<{ sql: string; params: unknown[] }>> = [];
  const prepare = vi.fn((sql: string) => {
    const statement = {
      sql,
      params: [] as unknown[],
      bind: vi.fn((...params: unknown[]) => {
        statement.params = params;
        return statement;
      }),
      first: vi.fn(async () => (sql.includes('SELECT id FROM domains') ? { id: 'domain_1' } : null))
    };
    statements.push(statement);
    return statement;
  });
  const batch = vi.fn(async (items: Array<{ sql: string; params: unknown[] }>) => {
    batches.push(items);
    return items.map(() => ({ meta: { changes: 1 } }));
  });
  const env = {
    DB: { prepare, batch },
    KV: {
      get: vi.fn(async (key: string) => (key === 'config:resend' ? JSON.stringify({ enabled: true, apiKey: 're_test' }) : null))
    }
  } as unknown as Env;
  return { env, statements, batches };
}

describe('Resend sending', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    clearConfigCache();
  });

  it('发送 CC 并保存到发件箱记录', async () => {
    const { env, batches } = createEnv();
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => Response.json({ id: 'resend_1' }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      sendMailWithResend(env, {
        from: 'Sender@Example.com',
        to: 'main@example.net',
        cc: ['COPY@example.net', 'copy@example.net', 'main@example.net', 'other@example.net'],
        subject: 'CC test',
        text: 'hello'
      })
    ).resolves.toMatchObject({ resendId: 'resend_1' });

    const request = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const payload = JSON.parse(String(request.body || '{}')) as Record<string, unknown>;
    expect(payload.cc).toEqual(['copy@example.net', 'other@example.net']);

    const insert = batches[0].find((statement) => statement.sql.includes('INSERT INTO sent_mails ('));
    expect(insert?.sql).toContain('cc_json');
    expect(insert?.params).toContain(JSON.stringify(['copy@example.net', 'other@example.net']));
  });

  it('拒绝无效抄送地址', async () => {
    const { env } = createEnv();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      sendMailWithResend(env, {
        from: 'sender@example.com',
        to: 'main@example.net',
        cc: ['not-an-email'],
        subject: 'CC test',
        text: 'hello'
      })
    ).rejects.toThrow('抄送邮箱格式不正确');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
