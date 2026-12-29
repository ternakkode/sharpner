/** How often an open editor repeats its presence, also when nothing changed. Hidden tabs may only wake once a minute. */
export const PRESENCE_REPEAT_MS = 60_000;
/** A browser that lost its network never says goodbye. After this long without a word it is suspected to be gone. */
export const PRESENCE_SILENT_MS = 2 * PRESENCE_REPEAT_MS;
/** A suspect gets this long to speak before it is dropped: after sleep, every live browser is silent for a moment. */
export const PRESENCE_GRACE_MS = 1.5 * PRESENCE_REPEAT_MS;
