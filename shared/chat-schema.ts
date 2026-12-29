import { z } from "zod";
import { maxTargets } from "./agent";
import { maxIncluded } from "./references";

const id = z.string().min(1).max(128);
const target = z.object({ id, rev: z.int().positive() });

export const agentChoice = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:/@+\[\]-]{0,127}$/);
const provider = z.enum(["codex", "claude"]);

export const optionsRequest = z.strictObject({
  fileId: z.uuid(),
  provider,
  model: agentChoice.optional(),
});

const turn = z.object({
  pageId: id,
  threadId: id,
  revision: z.int().positive(),
  provider,
  model: agentChoice.optional(),
  effort: agentChoice.optional(),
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
  z.strictObject({ action: z.literal("options") }),
  chatRequest.omit({ fileId: true }).extend({ action: z.literal("read") }),
  chatRequest.omit({ fileId: true, referenceIds: true }).extend({
    action: z.literal("apply"),
    binding: z
      .strictObject({
        sessionId: id,
        model: agentChoice.optional(),
        effort: agentChoice.optional(),
        directory: z.uuid(),
        scope: z.string().regex(/^[0-9a-f]{64}$/),
      })
      .optional(),
    contextRevision: z.int().nonnegative(),
    summary: z.string().trim().min(1).max(4000),
    changes: z.array(target.extend({ source: z.string().min(1).max(1_000_000) })).max(maxTargets),
    frames: z.array(newFrame).max(6),
  }),
]);
