import { z } from 'zod';

const attendeeSchema = z.object({
  name: z.string().nullable(),
  email: z.string().nullable(),
});

const actionItemSchema = z.object({
  id: z.number().int(),
  title: z.string(),
  description: z.string(),
  assignee: attendeeSchema.nullable(),
  status: z.enum(['PENDING', 'DONE']),
});

const transcriptEntrySchema = z.object({
  speaker: z.string(),
  text: z.string(),
  timestamp: z.union([z.number(), z.string()]),
});

export const circlebackWebhookSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  createdAt: z
    .string()
    .refine((value) => !Number.isNaN(Date.parse(value)), 'Invalid ISO date'),
  duration: z.number().nonnegative(),
  url: z.string().nullable(),
  recordingUrl: z.string().nullable(),
  tags: z.array(z.string()),
  icalUid: z.string().nullable(),
  attendees: z.array(attendeeSchema),
  notes: z.string().optional(),
  actionItems: z.array(actionItemSchema).optional(),
  transcript: z.array(transcriptEntrySchema).optional(),
  insights: z.record(z.unknown()).optional(),
});

export type CirclebackWebhookPayload = z.infer<typeof circlebackWebhookSchema>;
export type ActionItemStatus = 'PENDING' | 'DONE';

export const actionItemsQuerySchema = z.object({
  status: z.enum(['PENDING', 'DONE']).optional(),
});
