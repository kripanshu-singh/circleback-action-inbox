import type { DbPool } from './db.js';
import type { ActionItemStatus, CirclebackWebhookPayload } from './schema.js';

export interface ActionItemRecord {
  id: number;
  meetingId: string;
  meetingName: string;
  meetingLink: string;
  title: string;
  description: string;
  assignee: {
    name: string | null;
    email: string | null;
  } | null;
  status: ActionItemStatus;
  updatedAt: string;
}

interface ActionItemRow {
  id: string | number;
  meeting_id: string;
  meeting_name: string;
  title: string;
  description: string;
  assignee_name: string | null;
  assignee_email: string | null;
  status: ActionItemStatus;
  updated_at: Date | string;
}

const UPSERT_MEETING_SQL = `
  INSERT INTO meetings (
    id,
    name,
    created_at,
    duration_seconds,
    url,
    recording_url,
    tags,
    ical_uid,
    attendees,
    notes,
    transcript,
    insights,
    updated_at
  )
  VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::jsonb, $10, $11::jsonb, $12::jsonb, NOW())
  ON CONFLICT (id) DO UPDATE SET
    name = EXCLUDED.name,
    created_at = EXCLUDED.created_at,
    duration_seconds = EXCLUDED.duration_seconds,
    url = EXCLUDED.url,
    recording_url = EXCLUDED.recording_url,
    tags = EXCLUDED.tags,
    ical_uid = EXCLUDED.ical_uid,
    attendees = EXCLUDED.attendees,
    notes = COALESCE(EXCLUDED.notes, meetings.notes),
    transcript = COALESCE(EXCLUDED.transcript, meetings.transcript),
    insights = COALESCE(EXCLUDED.insights, meetings.insights),
    updated_at = NOW();
`;

const UPSERT_ACTION_ITEM_SQL = `
  INSERT INTO action_items (
    meeting_id,
    id,
    title,
    description,
    assignee_name,
    assignee_email,
    status,
    updated_at
  )
  VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
  ON CONFLICT (meeting_id, id) DO UPDATE SET
    title = EXCLUDED.title,
    description = EXCLUDED.description,
    assignee_name = EXCLUDED.assignee_name,
    assignee_email = EXCLUDED.assignee_email,
    status = EXCLUDED.status,
    updated_at = NOW();
`;

const LIST_ACTION_ITEMS_SQL = `
  SELECT
    ai.id,
    ai.meeting_id,
    m.name AS meeting_name,
    ai.title,
    ai.description,
    ai.assignee_name,
    ai.assignee_email,
    ai.status,
    ai.updated_at
  FROM action_items ai
  INNER JOIN meetings m ON m.id = ai.meeting_id
  WHERE ($1::text IS NULL OR ai.status = $1)
  ORDER BY m.created_at DESC, ai.id ASC;
`;

export async function upsertMeetingAndActionItems(
  pool: DbPool,
  payload: CirclebackWebhookPayload,
): Promise<void> {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    await client.query(UPSERT_MEETING_SQL, [
      payload.id,
      payload.name,
      payload.createdAt,
      payload.duration,
      payload.url,
      payload.recordingUrl,
      JSON.stringify(payload.tags),
      payload.icalUid,
      JSON.stringify(payload.attendees),
      payload.notes ?? null,
      payload.transcript !== undefined
        ? JSON.stringify(payload.transcript)
        : null,
      payload.insights !== undefined ? JSON.stringify(payload.insights) : null,
    ]);

    if (payload.actionItems !== undefined) {
      for (const item of payload.actionItems) {
        await client.query(UPSERT_ACTION_ITEM_SQL, [
          payload.id,
          item.id,
          item.title,
          item.description,
          item.assignee?.name ?? null,
          item.assignee?.email ?? null,
          item.status,
        ]);
      }
    }

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function listActionItems(
  pool: DbPool,
  status?: ActionItemStatus,
): Promise<ActionItemRecord[]> {
  const result = await pool.query<ActionItemRow>(LIST_ACTION_ITEMS_SQL, [
    status ?? null,
  ]);

  return result.rows.map((row) => ({
    id: Number(row.id),
    meetingId: row.meeting_id,
    meetingName: row.meeting_name,
    meetingLink: `https://circleback.ai/meetings/${encodeURIComponent(row.meeting_id)}`,
    title: row.title,
    description: row.description,
    assignee:
      row.assignee_name !== null || row.assignee_email !== null
        ? {
            name: row.assignee_name,
            email: row.assignee_email,
          }
        : null,
    status: row.status,
    updatedAt:
      row.updated_at instanceof Date
        ? row.updated_at.toISOString()
        : String(row.updated_at),
  }));
}
