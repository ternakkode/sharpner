import type { IncomingMessage } from "node:http";
import { z } from "zod";
import { localFilePage, maxLink, maxQuery, type ScreenLink } from "../../shared/references";

const request = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("status"), fileId: z.uuid() }),
  z.strictObject({
    action: z.literal("search"),
    fileId: z.uuid(),
    platform: z.enum(["web", "ios"]),
    query: z.string().trim().min(1).max(maxQuery),
  }),
]);

const limit = 6;
const screen = z.object({
  app_name: z.string().trim().min(1).max(200),
  mobbin_url: z
    .string()
    .max(maxLink)
    .refine((value) => {
      if (!URL.canParse(value)) return false;

      const url = new URL(value);

      return (
        url.protocol === "https:" && url.host === "mobbin.com" && !url.username && !url.password
      );
    }),
});

const results = z.object({ screens: z.array(screen).max(limit) });

type SearchResult = { enabled: boolean; screens?: ScreenLink[] };

export async function mobbin(
  req: IncomingMessage,
  json: string,
  signal: AbortSignal,
): Promise<SearchResult> {
  const input = request.safeParse(JSON.parse(json));

  if (!input.success || !localFilePage(req.headers.origin!, req.headers.referer, input.data.fileId))
    throw new Error("Open this file in local Chat.");

  const body = input.data;
  const key = process.env.MOBBIN_API_KEY?.trim();

  if (!key) return { enabled: false };

  const member = await fetch(
    `http://127.0.0.1:${req.socket.localPort}/api/files/${body.fileId}/members`,
    {
      redirect: "error",
      signal,
    },
  );

  if (!member.ok) throw new Error("File not found.");

  if (body.action === "status") return { enabled: true };

  try {
    const response = await fetch("https://api.mobbin.com/v1/screens/search", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
      body: JSON.stringify({ query: body.query, platform: body.platform, mode: "standard", limit }),
    });

    if (!response.ok) throw new Error();

    const { screens } = results.parse(await response.json());

    if (screens.some((s) => s.mobbin_url.includes(key) || s.app_name.includes(key)))
      throw new Error();

    return {
      enabled: true,
      screens: screens.map(({ app_name, mobbin_url }) => ({ app: app_name, link: mobbin_url })),
    };
  } catch {
    throw new Error("Mobbin search failed. Check your API access or try again later.");
  }
}
