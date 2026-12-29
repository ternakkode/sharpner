# No sign-in

This fork is for one person, or a few who trust each other, running Sharpner on their own machine. The original signs people in through Clerk, which needs an account with an outside service, keys and an internet connection before the first design. We removed accounts, workspaces, invites, agent authorization and agent keys completely instead of adding a bypass, because an optional sign-in is one wrong setting away from an open app that looks closed. One built-in member (`worker/member.ts`) and one workspace stay in the data, so files, comments, approvals and notifications work unchanged and upstream changes still merge.

What protects the designs is who can reach the app. It listens on `127.0.0.1`. `worker/guard.ts` answers only to this machine's own names and those in `ALLOWED_HOSTS`, so a website cannot reach a local copy through a name it controls, and it refuses requests that another website, or a script inside a design, sends to `/api` and `/mcp`.

## Consequences

- Whoever reaches the app, person or agent, can read, change and delete everything. It must never be on the open internet without a login in front.
- Everyone is the same member. Comments, approvals and cursors do not say which person made them, and an agent sees the file that was opened last, by anyone.
- A view link stays view only in the interface, but it is no barrier: the same person can open the app itself.
- Migration `0007` drops the Clerk columns and adds the built-in member and workspace. Files in a database from the original keep their old workspace and do not show up.
