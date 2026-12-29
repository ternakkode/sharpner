/** How often an open editor repeats its presence, also when nothing changed. Hidden tabs may only wake once a minute. */
export const PRESENCE_REPEAT_MS = 60_000;
/** A browser that lost its network never says goodbye. After this long without a word it counts as gone. */
export const PRESENCE_SILENT_MS = 3 * PRESENCE_REPEAT_MS;
