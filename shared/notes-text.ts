/** Authored HTML, CSS and labels may contain pasted credentials or embedded pictures. */
export function notesText(value: string): string {
  return value
    .replace(/data:image\/[^\s"'<>)]+/gi, "[image omitted]")
    .replace(
      /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g,
      "[redacted]",
    )
    .replace(/\b(Bearer|Basic)\s+[\w+/=.-]{8,}/gi, "$1 [redacted]")
    .replace(/(https?:\/\/)[^/\s"'<>@]+@/gi, "$1[redacted]@")
    .replace(/\/s\/[\w-]{43}(?![\w-])/g, "/s/[redacted]")
    .replace(
      /\b(?:sk-[\w-]{12,}|gh[pousr]_[\w-]{12,}|github_pat_[\w-]+|AKIA[A-Z\d]{16})\b/g,
      "[redacted]",
    )
    .replace(
      /(\b(?:[\w-]{0,48}[_-])?(?:api[_-]?key|password|passwd|secret|token|accessToken|clientSecret|authorization|signature)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s&"'<>;,}]+)/gi,
      "$1[redacted]",
    )
    .replace(/<input\b(?=[^>]*\btype\s*=\s*["']?password\b)[^>]*>/gi, '<input type="password">');
}
