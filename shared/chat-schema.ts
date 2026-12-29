import { z } from "zod";
import { maxTargets } from "./agent";
import { maxIncluded } from "./references";

const id = z.string().min(1).max(128);
const target = z.object({ id, rev: z.int().positive() });

const turn = z.object({
  pageId: id,
  threadId: id,
  revision: z.int().positive(),
  provider: z.enum(["codex", "claude"]),
});

export const chatRequest = turn
  .extend({
    fileId: z.uuid(),
    referenceIds: z
      .array(z.uuid())
      .max(maxIncluded)
      .refine((ids) => new Set(ids).size === ids.length)
      .optional(),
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
  chatRequest.omit({ fileId: true }).extend({ action: z.literal("read") }),
  chatRequest.omit({ fileId: true, referenceIds: true }).extend({
    action: z.literal("apply"),
    contextRevision: z.int().nonnegative(),
    summary: z.string().trim().min(1).max(4000),
    changes: z.array(target.extend({ source: z.string().min(1).max(1_000_000) })).max(maxTargets),
    frames: z.array(newFrame).max(6),
  }),
]);
