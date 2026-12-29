export const aspects = ["layout", "density", "navigation", "interaction"] as const;
export const maxIncluded = 3;
export const maxImageLength = 512 * 1024;
export const maxImageSide = 1600;
export const maxNotes = 1000;
export const maxLink = 2048;
export const maxQuery = 500;

export type Reference = {
  id: string;
  aspect: (typeof aspects)[number];
  notes: string;
  link: string;
  image: string | null;
};

export type ScreenLink = { app: string; link: string };

export function localFilePage(origin: string, referer: string | undefined, id: string): boolean {
  if (!referer || !URL.canParse(referer)) return false;

  const page = new URL(referer);

  return page.origin === origin && page.pathname.replace(/\/$/, "") === `/f/${id}`;
}
