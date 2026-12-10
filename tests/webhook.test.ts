import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { loadConfig, type AppConfig } from '../src/config.js';
import type { DbClient, DbPool, DbQueryResult } from '../src/db.js';
import type { Logger } from '../src/logger.js';

interface StoredMeeting {
  id: string;
  name: string;
  createdAt: string;
  duration: number;
  url: string | null;
  recordingUrl: string | null;
  tags: unknown;
  icalUid: string | null;
  attendees: unknown;
  notes: string | null;
  transcript: unknown;
  insights: unknown;
}

interface StoredActionItem {
  meeting_id: string;
  id: number;
  title: string;
  description: string;
  assignee_name: string | null;
  assignee_email: string | null;
  status: 'PENDING' | 'DONE';
  updated_at: Date;
}

class InMemoryPgPool implements DbPool {
  meetings = new Map<string, StoredMeeting>();
  actionItems = new Map<string, StoredActionItem>();
  failOnQueryMatch: RegExp | null = null;

  private cloneState() {
    return {
      meetings: new Map(this.meetings),
      actionItems: new Map(this.actionItems),
    };
  }

  async query<T extends Record<string, unknown>>(
    text: string,
    params: unknown[] = [],
  ): Promise<DbQueryResult<T>> {
    if (this.failOnQueryMatch?.test(text)) {
      throw new Error('Simulated database failure');
    }

    if (text.includes('FROM action_items ai')) {
      const statusFilter = (params[0] as string | null) ?? null;
      const rows = Array.from(this.actionItems.values())
        .filter((item) => !statusFilter || item.status === statusFilter)
        .map((item) => {
          const meeting = this.meetings.get(item.meeting_id);
          return {
            id: item.id,
            meeting_id: item.meeting_id,
            meeting_name: meeting?.name ?? '',
            title: item.title,
            description: item.description,
            assignee_name: item.assignee_name,
            assignee_email: item.assignee_email,
            status: item.status,
            updated_at: item.updated_at,
          };
        })
        .sort((a, b) => a.id - b.id);

      return {
        rows: rows as unknown as T[],
        rowCount: rows.length,
      };
    }

    return { rows: [] as T[], rowCount: 0 };
  }

  async connect(): Promise<DbClient> {
    let txMeetings = new Map(this.meetings);
    let txActionItems = new Map(this.actionItems);
    let inTransaction = false;

    const client: DbClient = {
      query: async <T extends Record<string, unknown>>(
        text: string,
        params: unknown[] = [],
      ): Promise<DbQueryResult<T>> => {
        if (this.failOnQueryMatch?.test(text)) {
          throw new Error('Simulated database failure');
        }

        const trimmed = text.trim();
        if (trimmed === 'BEGIN') {
          const snapshot = this.cloneState();
          txMeetings = snapshot.meetings;
          txActionItems = snapshot.actionItems;
          inTransaction = true;
          return { rows: [], rowCount: 0 };
        }

        if (trimmed === 'COMMIT') {
          if (inTransaction) {
            this.meetings = txMeetings;
            this.actionItems = txActionItems;
            inTransaction = false;
          }
          return { rows: [], rowCount: 0 };
        }

        if (trimmed === 'ROLLBACK') {
          inTransaction = false;
          return { rows: [], rowCount: 0 };
        }

        const targetMeetings = inTransaction ? txMeetings : this.meetings;
        const targetItems = inTransaction ? txActionItems : this.actionItems;

        if (text.includes('INSERT INTO meetings')) {
          const id = params[0] as string;
          const existing = targetMeetings.get(id);
          targetMeetings.set(id, {
            id,
            name: params[1] as string,
            createdAt: params[2] as string,
            duration: params[3] as number,
            url: (params[4] as string | null) ?? null,
            recordingUrl: (params[5] as string | null) ?? null,
            tags: params[6],
            icalUid: (params[7] as string | null) ?? null,
            attendees: params[8],
            notes: (params[9] as string | null) ?? existing?.notes ?? null,
            transcript: params[10] ?? existing?.transcript ?? null,
            insights: params[11] ?? existing?.insights ?? null,
          });
          return { rows: [], rowCount: 1 };
        }

        if (text.includes('INSERT INTO action_items')) {
          const meetingId = params[0] as string;
          const itemId = params[1] as number;
          const key = `${meetingId}:${itemId}`;
          targetItems.set(key, {
            meeting_id: meetingId,
            id: itemId,
            title: params[2] as string,
            description: params[3] as string,
            assignee_name: (params[4] as string | null) ?? null,
            assignee_email: (params[5] as string | null) ?? null,
            status: params[6] as 'PENDING' | 'DONE',
            updated_at: new Date(),
          });
          return { rows: [], rowCount: 1 };
        }

        return this.query<T>(text, params);
      },
      release: () => {},
    };

    return client;
  }

  async end(): Promise<void> {}
}

const TEST_CONFIG: AppConfig = {
  PORT: 3000,
  DATABASE_URL: 'postgres://postgres:postgres@localhost:5432/circleback_inbox',
  CIRCLEBACK_WEBHOOK_SECRET: 'test-webhook-secret-12345',
  API_BEARER_TOKEN: 'test-api-bearer-token-67890',
};

const samplePayloadPath = path.resolve(
  process.cwd(),
  'samples/meeting-webhook.json',
);
const sampleRaw = fs.readFileSync(samplePayloadPath, 'utf8');
const samplePayload = JSON.parse(sampleRaw) as Record<string, unknown>;

function signBody(body: string | Buffer, secret = TEST_CONFIG.CIRCLEBACK_WEBHOOK_SECRET): string {
  return crypto.createHmac('sha256', secret).update(body).digest('hex');
}

function createSilentLogger(capturedLogs?: string[]): Logger {
  return {
    info(event, meta) {
      capturedLogs?.push(JSON.stringify({ level: 'info', event, meta }));
    },
    error(event, meta) {
      capturedLogs?.push(JSON.stringify({ level: 'error', event, meta }));
    },
  };
}

describe('Circleback Webhook Receiver', () => {
  it('refuses to start if required env variables are missing', () => {
    expect(() => loadConfig({})).toThrow(/Invalid configuration/);
    expect(() =>
      loadConfig({
        DATABASE_URL: 'postgres://localhost/db',
        CIRCLEBACK_WEBHOOK_SECRET: 'secret',
      }),
    ).toThrow(/API_BEARER_TOKEN/);
  });

  it('accepts a valid signed webhook and stores meeting + action items', async () => {
    const pool = new InMemoryPgPool();
    const logs: string[] = [];
    const app = createApp({
      pool,
      config: TEST_CONFIG,
      logger: createSilentLogger(logs),
    });

    const signature = signBody(sampleRaw);
    const res = await request(app)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('x-signature', signature)
      .send(sampleRaw);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      ok: true,
      meetingId: 'mtg_01JFAKE9SAMPLE001',
    });
    expect(pool.meetings.size).toBe(1);
    expect(pool.actionItems.size).toBe(2);

    // Ensure sensitive fields are never logged
    const joinedLogs = logs.join('\n');
    expect(joinedLogs).not.toContain(TEST_CONFIG.CIRCLEBACK_WEBHOOK_SECRET);
    expect(joinedLogs).not.toContain('alice@example.com');
    expect(joinedLogs).not.toContain('Reviewed Q4 webhook reliability');
    expect(joinedLogs).not.toContain('verifies raw body HMAC signatures');
  });

  it('returns 401 when signature header is missing', async () => {
    const pool = new InMemoryPgPool();
    const app = createApp({
      pool,
      config: TEST_CONFIG,
      logger: createSilentLogger(),
    });

    const res = await request(app)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .send(sampleRaw);

    expect(res.status).toBe(401);
    expect(pool.meetings.size).toBe(0);
  });

  it('returns 401 when signature is wrong or different length', async () => {
    const pool = new InMemoryPgPool();
    const app = createApp({
      pool,
      config: TEST_CONFIG,
      logger: createSilentLogger(),
    });

    const wrongLengthRes = await request(app)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('x-signature', 'short-sig')
      .send(sampleRaw);

    expect(wrongLengthRes.status).toBe(401);

    const wrongSigRes = await request(app)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('x-signature', '0'.repeat(64))
      .send(sampleRaw);

    expect(wrongSigRes.status).toBe(401);
    expect(pool.meetings.size).toBe(0);
  });

  it('returns 400 for invalid JSON or invalid schema', async () => {
    const pool = new InMemoryPgPool();
    const app = createApp({
      pool,
      config: TEST_CONFIG,
      logger: createSilentLogger(),
    });

    const badJson = '{not-valid-json';
    const jsonRes = await request(app)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('x-signature', signBody(badJson))
      .send(badJson);

    expect(jsonRes.status).toBe(400);

    const badSchema = JSON.stringify({ id: 'mtg_only_id' });
    const schemaRes = await request(app)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('x-signature', signBody(badSchema))
      .send(badSchema);

    expect(schemaRes.status).toBe(400);
    expect(pool.meetings.size).toBe(0);
  });

  it('is idempotent on repeated delivery (still one meeting and no duplicate items)', async () => {
    const pool = new InMemoryPgPool();
    const app = createApp({
      pool,
      config: TEST_CONFIG,
      logger: createSilentLogger(),
    });

    const first = await request(app)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('x-signature', signBody(sampleRaw))
      .send(sampleRaw);

    expect(first.status).toBe(200);

    const second = await request(app)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('x-signature', signBody(sampleRaw))
      .send(sampleRaw);

    expect(second.status).toBe(200);
    expect(pool.meetings.size).toBe(1);
    expect(pool.actionItems.size).toBe(2);
  });

  it('does not delete stored action items when a subsequent delivery omits actionItems', async () => {
    const pool = new InMemoryPgPool();
    const app = createApp({
      pool,
      config: TEST_CONFIG,
      logger: createSilentLogger(),
    });

    await request(app)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('x-signature', signBody(sampleRaw))
      .send(sampleRaw)
      .expect(200);

    const withoutActionItems = { ...samplePayload };
    delete withoutActionItems.actionItems;
    delete withoutActionItems.notes;
    delete withoutActionItems.transcript;
    delete withoutActionItems.insights;

    const rawPartial = JSON.stringify(withoutActionItems);
    const res = await request(app)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('x-signature', signBody(rawPartial))
      .send(rawPartial);

    expect(res.status).toBe(200);
    expect(pool.meetings.size).toBe(1);
    expect(pool.actionItems.size).toBe(2);
  });

  it('returns 500 and rolls back if the database fails before commit', async () => {
    const pool = new InMemoryPgPool();
    pool.failOnQueryMatch = /COMMIT/;
    const app = createApp({
      pool,
      config: TEST_CONFIG,
      logger: createSilentLogger(),
    });

    const res = await request(app)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('x-signature', signBody(sampleRaw))
      .send(sampleRaw);

    expect(res.status).toBe(500);
    expect(pool.meetings.size).toBe(0);
    expect(pool.actionItems.size).toBe(0);
  });

  it('protects GET /action-items with bearer auth and returns pending items with meeting link', async () => {
    const pool = new InMemoryPgPool();
    const app = createApp({
      pool,
      config: TEST_CONFIG,
      logger: createSilentLogger(),
    });

    await request(app)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('x-signature', signBody(sampleRaw))
      .send(sampleRaw)
      .expect(200);

    await request(app).get('/action-items?status=PENDING').expect(401);
    await request(app)
      .get('/action-items?status=PENDING')
      .set('Authorization', 'Bearer wrong-token')
      .expect(401);

    const res = await request(app)
      .get('/action-items?status=PENDING')
      .set('Authorization', `Bearer ${TEST_CONFIG.API_BEARER_TOKEN}`)
      .expect(200);

    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0]).toMatchObject({
      id: 101,
      meetingId: 'mtg_01JFAKE9SAMPLE001',
      meetingName: 'Weekly Engineering Sync',
      meetingLink: 'https://circleback.ai/meetings/mtg_01JFAKE9SAMPLE001',
      title: 'Add signature verification tests',
      status: 'PENDING',
    });
  });
});
