import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import 'dotenv/config';

async function main(): Promise<void> {
  const secret = process.env.CIRCLEBACK_WEBHOOK_SECRET;
  if (!secret) {
    throw new Error('CIRCLEBACK_WEBHOOK_SECRET is required to sign the sample payload');
  }

  const targetUrl =
    process.env.WEBHOOK_URL ??
    `http://localhost:${process.env.PORT ?? '3000'}/webhook`;

  const samplePath = path.resolve(
    process.cwd(),
    process.argv[2] ?? 'samples/meeting-webhook.json',
  );

  const rawBody = await fs.readFile(samplePath);
  const signature = crypto
    .createHmac('sha256', secret)
    .update(rawBody)
    .digest('hex');

  const response = await fetch(targetUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-signature': signature,
    },
    body: rawBody,
  });

  const text = await response.text();
  console.log(`POST ${targetUrl} -> ${response.status}`);
  console.log(text);

  if (!response.ok) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
