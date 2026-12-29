import { useMemo, useSyncExternalStore } from "react";

/** Subscribe once per breakpoint, including through rapid camera updates. */
export function useMediaQuery(query: string) {
  const { subscribe, snapshot } = useMemo(() => {
    const media = matchMedia(query);
    return {
      subscribe(changed: () => void) {
        media.addEventListener("change", changed);
        return () => media.removeEventListener("change", changed);
      },
      snapshot: () => media.matches,
    };
  }, [query]);
  return useSyncExternalStore(subscribe, snapshot);
}

/** Wide enough for centred dialogs and anchored popovers; narrower screens get bottom sheets. */
export const useDesktop = () => useMediaQuery("(min-width: 640px)");
