import { z } from "zod";
import { frameStates } from "./frame-review";
import { maxTargets } from "./agent";
import { maxIncluded } from "./references";

const id = z.string().min(1).max(128);
const target = z.object({ id, rev: z.int().positive() });

export const reviewRequest = z.object({ fileId: z.uuid(), pageId: id, target }).strict();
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
  state: z.enum(frameStates).optional(),
});

const request = turn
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

export const elementPatch = z.strictObject({
  text: z
    .string()
    .max(2000)
    .refine((value) => !value.includes("\0"))
    .optional(),
  color: z
    .string()
    .regex(/^(?:#[a-fA-F0-9]{6}|--color-[\w-]+)$/)
    .optional(),
  padding: z
    .union([z.int().min(0).max(128), z.string().regex(/^--spacing(?:-[\w-]+)?$/)])
    .optional(),
});

const element = z.strictObject({
  offset: z.int().nonnegative(),
  tag: z.string().min(1).max(128),
  patch: elementPatch.optional(),
});

export type ElementTarget = z.infer<typeof element>;
export type ElementPatch = z.infer<typeof elementPatch>;
export const layoutTurn = request.omit({ state: true });
export type LayoutTurn = z.infer<typeof layoutTurn>;
export const chatSelection = request.pick({ pageId: true, targets: true });
export const chatRequest = request
  .extend({ element: element.optional() })
  .refine((turn) => !turn.element || (!turn.state && turn.targets.length === 1));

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
  reviewRequest.omit({ fileId: true }).extend({ action: z.literal("review") }),
  request
    .omit({ fileId: true })
    .extend({ action: z.literal("read"), visual: z.boolean().optional() }),
  request.omit({ fileId: true, referenceIds: true }).extend({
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
    visual: z.boolean().optional(),
    designRev: z.string().optional(),
    summary: z.string().trim().min(1).max(4000),
    changes: z.array(target.extend({ source: z.string().min(1).max(1_000_000) })).max(maxTargets),
    frames: z.array(newFrame).max(6),
  }),
]);
