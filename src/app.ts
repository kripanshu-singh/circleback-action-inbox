import express, {
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import type { AppConfig } from './config.js';
import type { DbPool } from './db.js';
import { createLogger, type Logger } from './logger.js';
import {
  listActionItems,
  upsertMeetingAndActionItems,
} from './repository.js';
import {
  actionItemsQuerySchema,
  circlebackWebhookSchema,
} from './schema.js';
import { verifyBearerToken, verifyWebhookSignature } from './signature.js';

export interface AppDependencies {
  pool: DbPool;
  config: AppConfig;
  logger?: Logger;
}

export function createApp({ pool, config, logger = createLogger() }: AppDependencies) {
  const app = express();
  app.disable('x-powered-by');

  app.get('/health', (_req: Request, res: Response) => {
    res.status(200).json({ ok: true });
  });

  app.post(
    '/webhook',
    express.raw({ type: '*/*', limit: '10mb' }),
    async (req: Request, res: Response) => {
      const rawBody = Buffer.isBuffer(req.body)
        ? req.body
        : Buffer.alloc(0);

      const signature = req.header('x-signature');
      if (
        !verifyWebhookSignature(
          rawBody,
          signature,
          config.CIRCLEBACK_WEBHOOK_SECRET,
        )
      ) {
        logger.info('webhook.unauthorized', {
          hasSignature: Boolean(signature),
          bodyBytes: rawBody.length,
        });
        res.status(401).json({ error: 'Invalid or missing signature' });
        return;
      }

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawBody.toString('utf8'));
      } catch {
        logger.info('webhook.invalid_json', { bodyBytes: rawBody.length });
        res.status(400).json({ error: 'Invalid JSON payload' });
        return;
      }

      const validated = circlebackWebhookSchema.safeParse(parsedJson);
      if (!validated.success) {
        logger.info('webhook.invalid_schema', {
          issueCount: validated.error.issues.length,
        });
        res.status(400).json({
          error: 'Invalid webhook payload schema',
          issues: validated.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        });
        return;
      }

      try {
        await upsertMeetingAndActionItems(pool, validated.data);
        logger.info('webhook.stored', {
          meetingId: validated.data.id,
          actionItemCount: validated.data.actionItems?.length ?? null,
        });
        res.status(200).json({
          ok: true,
          meetingId: validated.data.id,
        });
      } catch (error) {
        logger.error('webhook.db_error', {
          meetingId: validated.data.id,
          errorMessage:
            error instanceof Error ? error.message : 'Unknown database error',
        });
        res.status(500).json({ error: 'Failed to store meeting webhook' });
      }
    },
  );

  app.get('/action-items', async (req: Request, res: Response) => {
    if (!verifyBearerToken(req.header('authorization'), config.API_BEARER_TOKEN)) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const queryResult = actionItemsQuerySchema.safeParse(req.query);
    if (!queryResult.success) {
      res.status(400).json({ error: 'Invalid status query parameter' });
      return;
    }

    try {
      const items = await listActionItems(pool, queryResult.data.status);
      logger.info('action_items.listed', {
        status: queryResult.data.status ?? 'ALL',
        count: items.length,
      });
      res.status(200).json({ items });
    } catch (error) {
      logger.error('action_items.db_error', {
        errorMessage:
          error instanceof Error ? error.message : 'Unknown database error',
      });
      res.status(500).json({ error: 'Failed to fetch action items' });
    }
  });

  app.use(
    (
      err: unknown,
      _req: Request,
      res: Response,
      _next: NextFunction,
    ) => {
      if (
        typeof err === 'object' &&
        err !== null &&
        'type' in err &&
        err.type === 'entity.too.large'
      ) {
        res.status(413).json({ error: 'Payload exceeds 10mb limit' });
        return;
      }

      logger.error('http.unhandled_error', {
        errorMessage: err instanceof Error ? err.message : 'Unknown error',
      });
      res.status(500).json({ error: 'Internal server error' });
    },
  );

  return app;
}
