export interface Logger {
  info(event: string, meta?: Record<string, unknown>): void;
  error(event: string, meta?: Record<string, unknown>): void;
}

const FORBIDDEN_KEYS = new Set([
  'secret',
  'transcript',
  'notes',
  'email',
  'assigneeemail',
  'authorization',
  'x-signature',
  'token',
]);

const EMAIL_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

function sanitizeValue(value: unknown): unknown {
  if (typeof value === 'string') {
    return value.replace(EMAIL_PATTERN, '[REDACTED_EMAIL]');
  }
  if (Array.isArray(value)) {
    return value.map(sanitizeValue);
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(key.toLowerCase())) {
        continue;
      }
      out[key] = sanitizeValue(val);
    }
    return out;
  }
  return value;
}

function formatEntry(
  level: 'info' | 'error',
  event: string,
  meta?: Record<string, unknown>,
): string {
  const sanitizedMeta = meta
    ? (sanitizeValue(meta) as Record<string, unknown>)
    : undefined;
  return JSON.stringify({
    level,
    event,
    timestamp: new Date().toISOString(),
    ...(sanitizedMeta ? { meta: sanitizedMeta } : {}),
  });
}

export function createLogger(): Logger {
  return {
    info(event, meta) {
      console.log(formatEntry('info', event, meta));
    },
    error(event, meta) {
      console.error(formatEntry('error', event, meta));
    },
  };
}
