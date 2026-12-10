# circleback-action-inbox

A small, production-minded webhook receiver for [Circleback](https://circleback.ai/docs/support/automations/export-meeting-data-with-webhooks) meeting exports. It verifies `x-signature` HMAC-SHA256 headers over the raw request body, validates payloads with Zod, upserts meetings and action items idempotently in a single PostgreSQL transaction using `pg`, and exposes a bearer-token-protected endpoint to list open action items.

## Setup

1. Copy `.env.example` to `.env` and fill in your secrets:

   ```bash
   cp .env.example .env
   ```

   Required environment variables:
   - `DATABASE_URL` — PostgreSQL connection string
   - `CIRCLEBACK_WEBHOOK_SECRET` — Circleback webhook signing secret
   - `API_BEARER_TOKEN` — Bearer token for `GET /action-items`
   - `PORT` — HTTP port (optional, defaults to `3000`)

2. Start PostgreSQL with Docker Compose (auto-applies `sql/schema.sql` on first boot):

   ```bash
   docker compose up -d
   ```

   If you are using an existing PostgreSQL instance, apply `sql/schema.sql` manually:

   ```bash
   psql "$DATABASE_URL" -f sql/schema.sql
   ```

3. Install dependencies:

   ```bash
   npm install
   ```

## Run

Development mode (with auto-reload):

```bash
npm run dev
```

Production build & start:

```bash
npm run build
npm start
```

Send the signed sample payload to a running local server:

```bash
npm run send-sample
```

Query pending action items:

```bash
curl -H "Authorization: Bearer $API_BEARER_TOKEN" \
  "http://localhost:3000/action-items?status=PENDING"
```

## Test

```bash
npm test
```

> **Note:** This service was tested with sample payloads (`samples/meeting-webhook.json`) and an in-memory `pg` pool test double, not against live Circleback webhook deliveries.

## Design Decisions

- **Raw body verification before JSON parsing:** `POST /webhook` uses `express.raw({ type: '*/*', limit: '10mb' })` so HMAC-SHA256 is computed over the exact bytes Circleback signed, avoiding key-reordering or whitespace changes from `express.json()`.
- **Timing-safe comparisons:** Both `x-signature` and `Authorization: Bearer ...` checks compare UTF-8/hex buffers using `crypto.timingSafeEqual` after checking buffer lengths first.
- **Transactional idempotency:** `upsertMeetingAndActionItems` wraps both the `meetings` upsert (`ON CONFLICT (id) DO UPDATE`) and `action_items` upserts (`ON CONFLICT (meeting_id, id) DO UPDATE`) in a single `BEGIN ... COMMIT` transaction. `200` is returned only after `COMMIT` succeeds; any database error triggers `ROLLBACK` and returns `500`.
- **Outcome tolerance:** Because Circleback users choose which meeting outcomes to export, `notes`, `actionItems`, `transcript`, and `insights` are optional. Omitting `actionItems` (or other optional outcomes) in a subsequent delivery preserves previously stored rows/columns instead of deleting them.
- **Privacy-safe logging:** Structured logs emit only operational metadata (`meetingId`, `actionItemCount`, `status`, `bodyBytes`) and never log secrets, transcripts, notes, or email addresses.

## Limitations

- Automated tests use an in-memory `pg` pool double rather than a live PostgreSQL container, so SQL syntax and constraints should also be verified against your target Postgres instance (`docker compose up -d`).
- If an action item is deleted inside Circleback after an earlier webhook delivery, omitting or updating the meeting will not automatically delete previously stored action items (preserving items when `actionItems` is omitted is prioritized).
- No built-in rate limiting or reverse-proxy TLS termination; deploy behind a TLS-terminating proxy/load balancer in production.
