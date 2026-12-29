# Reporting a vulnerability

This fork has no sign-in, on purpose: whoever reaches the app can read and change
every design. That is not a vulnerability. A way past `worker/guard.ts`, such as a
website that can reach a local copy, is one.

Use GitHub's private vulnerability reporting: [this repository's](../../security/advisories/new)
for what the fork changed, and [the original project's](https://github.com/Royal-lobster/sharpner/security/advisories/new)
for a problem that exists there too. Include reproduction steps, the affected
version, and the impact you observed. Keep credentials and private designs out of
public issues.

Security fixes target the latest version on `main`. Older deployments should
upgrade before applying a fix locally.
