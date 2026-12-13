/**
 * Telling somebody when something fails.
 *
 * Written 2026-12 after 66 unattended nights in which a fatal backup failure
 * was logged, buried under 14,691 scanner 404s, and seen by nobody. Adam's
 * instruction: "add an alert to anything that could fail silently."
 */
import { env as testEnv } from 'cloudflare:test';
import { describe, it, expect, beforeEach } from 'vitest';
import worker from '../src/index';
import { db } from './helpers';
import { runAlertDigest, ALERT_CHECKED_KEY } from '../src/lib/alerts';
import { putWithRetry } from '../src/lib/backup';
import { SYSTEM_ALERT } from '../src/lib/emailTemplates';
import { newId } from '../src/lib/ids';
import type { Env, RequestContext } from '../src/types';

const ctx: RequestContext = {
  requestId: 'test-alerts', session: null, ip: null, userAgent: null,
} as unknown as RequestContext;

const mailEnv = (over: Partial<Env> = {}): Env => ({
  ...(testEnv as unknown as Env),
  EMAIL_FROM: 'Foundation <grants@example.org>',
  STAFF_BASE_URL: 'https://grants.example.org',
  ...over,
});

async function admin(email = `admin-${crypto.randomUUID().slice(0, 8)}@example.org`) {
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO users (id, email, role, organization_id, is_active, created_at, updated_at)
       VALUES (?,?,'admin',NULL,1,?,?)`,
    )
    .bind(newId(), email, now, now)
    .run();
  return email;
}

async function logged(code: string, severity: 'warn' | 'error' | 'fatal', at = new Date()) {
  await db
    .prepare(
      `INSERT INTO error_log (id, severity, code, message, created_at) VALUES (?,?,?,?,?)`,
    )
    .bind(newId(), severity, code, `${code} happened`, at.toISOString())
    .run();
}

async function backedUp(at: Date) {
  await db
    .prepare(
      `INSERT INTO audit_log (id, actor_kind, action, entity_type, entity_id, created_at)
       VALUES (?, 'system', 'data.exported', 'export', ?, ?)`,
    )
    .bind(newId(), newId(), at.toISOString())
    .run();
}

const alertsTo = async (email: string) =>
  (await db
    .prepare(`SELECT COUNT(*) AS n FROM email_messages WHERE to_email = ? AND template_key = 'system_alert'`)
    .bind(email)
    .first<{ n: number }>())!.n;

beforeEach(async () => {
  await testEnv.SESSIONS.delete(ALERT_CHECKED_KEY);
});

describe('the nightly alert', () => {
  it('stays silent on a quiet night', async () => {
    const to = await admin();
    await backedUp(new Date());
    const r = await runAlertDigest(mailEnv(), ctx);
    expect(r).toEqual({ problems: 0, mailed: 0 });
    expect(await alertsTo(to)).toBe(0);
  });

  it('mails every admin when something failed -- the 10 November backup, say', async () => {
    const to = await admin();
    await backedUp(new Date());
    await logged('BACKUP_FAILED', 'fatal');

    const r = await runAlertDigest(mailEnv(), ctx);
    expect(r.problems).toBe(1);
    expect(await alertsTo(to)).toBe(1);
  });

  it('ignores warnings, which is where scanner noise lives', async () => {
    const to = await admin();
    await backedUp(new Date());
    for (let i = 0; i < 20; i++) await logged('NOT_FOUND', 'warn');
    expect((await runAlertDigest(mailEnv(), ctx)).problems).toBe(0);
    expect(await alertsTo(to)).toBe(0);
  });

  it('reports a stale backup even when nothing logged an error', async () => {
    const to = await admin();
    await backedUp(new Date(Date.now() - 3 * 86_400_000));
    const r = await runAlertDigest(mailEnv(), ctx);
    expect(r.problems).toBe(1);
    expect(await alertsTo(to)).toBe(1);
  });

  it('does not report the same failure two nights running', async () => {
    const to = await admin();
    await backedUp(new Date());
    await logged('EMAIL_SEND_FAILED', 'error', new Date(Date.now() - 60_000));
    await runAlertDigest(mailEnv(), ctx);
    const second = await runAlertDigest(mailEnv(), ctx, new Date(Date.now() + 86_400_000));
    // The window moved past it; and the backup is now "a day old", not stale.
    expect(second.problems).toBe(0);
    expect(await alertsTo(to)).toBe(1);
  });
});

describe('the alert letter', () => {
  it('says what broke in words, with the code underneath', () => {
    const r = SYSTEM_ALERT.render({
      lines: [{
        what: 'The nightly backup did not complete.', code: 'BACKUP_FAILED', count: 1,
        lastDisplay: 'November 10, 2026 1:00 AM CST', detail: 'put: internal error (10001)',
      }],
      backupWarning: null,
      reviewUrl: 'https://grants.example.org/data-health',
    });
    expect(r.subject).toBe('Steward: 1 problem needs a look');
    expect(r.text).toContain('The nightly backup did not complete. Once, last November 10, 2026');
    expect(r.text).toContain('BACKUP_FAILED: put: internal error (10001)');
    expect(r.html).toContain('Open Data health');
  });
});

describe('the nightly run as a whole', () => {
  const fire = (e: Env) => worker.scheduled({ cron: '0 7 * * *' } as ScheduledController, e, {} as ExecutionContext);

  it('pings the heartbeat on a night when every job succeeded', async () => {
    /*
     * The positive case, without which the negative one below proves
     * nothing: if the stand-in fetch never reached the Worker, "no ping"
     * would pass whatever the code did.
     */
    const pings: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      pings.push(String(input));
      return new Response('ok');
    }) as typeof fetch;
    try {
      await fire(mailEnv({ HEARTBEAT_URL: 'https://hc.example.org/ping/abc' }));
      expect(pings.filter((u) => u.includes('hc.example.org'))).toHaveLength(1);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('does not ping when a job failed, so the monitor notices', async () => {
    const pings: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      pings.push(String(input));
      return new Response('ok');
    }) as typeof fetch;
    try {
      // BACKUPS unbound makes the backup job throw, so the run fails.
      await fire(mailEnv({ HEARTBEAT_URL: 'https://hc.example.org/ping/abc', BACKUPS: undefined as never }))
        .catch(() => undefined);
      expect(pings.filter((u) => u.includes('hc.example.org'))).toHaveLength(0);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe('the error log keeps signal, not scanner noise', () => {
  const ORIGIN = 'https://apply.example.org';
  const get = (path: string, headers: Record<string, string> = {}) =>
    worker.fetch(new Request(`${ORIGIN}${path}`, { headers }), testEnv as unknown as Env, {} as ExecutionContext);
  const notFoundRows = async () =>
    (await db.prepare(`SELECT COUNT(*) AS n FROM error_log WHERE code = 'NOT_FOUND'`).first<{ n: number }>())!.n;

  it('answers a scanner 404 without writing a row', async () => {
    const before = await notFoundRows();
    for (const p of ['/.env', '/.git/config', '/phpinfo.php']) {
      expect((await get(p)).status).toBe(404);
    }
    expect(await notFoundRows()).toBe(before);
  });

  it('still records an API miss and a browser following a bad link', async () => {
    const before = await notFoundRows();
    expect((await get('/api/no-such-thing')).status).toBe(404);
    expect((await get('/.env', { 'sec-fetch-site': 'none' })).status).toBe(404);
    expect(await notFoundRows()).toBe(before + 2);
  });
});

describe('a backup write that hits a blip', () => {
  const bucket = (failures: number) => {
    let calls = 0;
    return {
      calls: () => calls,
      put: async () => {
        calls += 1;
        if (calls <= failures) throw new Error('We encountered an internal error. Please try again. (10001)');
        return null;
      },
    } as unknown as R2Bucket & { calls: () => number };
  };
  const noWait = async () => undefined;

  it('retries R2 10001 and succeeds', async () => {
    const b = bucket(2);
    await putWithRetry(b, 'k', 'body', {}, 3, noWait);
    expect(b.calls()).toBe(3);
  });

  it('gives up after three tries and fails loudly', async () => {
    const b = bucket(5);
    await expect(putWithRetry(b, 'k', 'body', {}, 3, noWait)).rejects.toThrow('10001');
    expect(b.calls()).toBe(3);
  });
});
