import { z } from "zod";
import { frameStates } from "./frame-review";
import { maxTargets } from "./agent";

const id = z.string().min(1).max(128);
const target = z.object({ id, rev: z.int().positive() });

export const reviewRequest = z.object({ fileId: z.uuid(), pageId: id, target }).strict();

const turn = z.object({
  pageId: id,
  threadId: id,
  revision: z.int().positive(),
  provider: z.enum(["codex", "claude"]),
  state: z.enum(frameStates).optional(),
});

export const chatRequest = turn
  .extend({
    fileId: z.uuid(),
    targets: z
      .array(target)
      .max(maxTargets)
      .refine((items) => new Set(items.map((item) => item.id)).size === items.length),
  })
  .strict();

export const newFrame = z.object({
  name: z.string().trim().min(1).max(200),
  width: z.int().min(1).max(4096),
  height: z.int().min(1).max(8192).nullish(),
  source: z
    .string()
    .min(1)
    .max(200_000)
    .refine((s) => !!s.trim()),
});

export const localRequest = z.discriminatedUnion("action", [
  reviewRequest.omit({ fileId: true }).extend({ action: z.literal("review") }),
  chatRequest.omit({ fileId: true }).extend({ action: z.literal("read") }),
  chatRequest.omit({ fileId: true }).extend({
    action: z.literal("apply"),
    designRev: z.string().optional(),
    summary: z.string().trim().min(1).max(4000),
    changes: z.array(target.extend({ source: z.string().min(1).max(1_000_000) })).max(maxTargets),
    frames: z.array(newFrame).max(6),
  }),
]);
