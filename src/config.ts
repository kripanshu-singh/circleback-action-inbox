import { z } from 'zod';

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().trim().min(1, 'DATABASE_URL is required'),
  CIRCLEBACK_WEBHOOK_SECRET: z
    .string()
    .trim()
    .min(1, 'CIRCLEBACK_WEBHOOK_SECRET is required'),
  API_BEARER_TOKEN: z.string().trim().min(1, 'API_BEARER_TOKEN is required'),
});

export type AppConfig = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const missing = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid configuration: ${missing}`);
  }
  return parsed.data;
}
