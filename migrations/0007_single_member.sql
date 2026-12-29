-- This fork has no accounts: everyone who can reach the app acts as this member (worker/member.ts).
DROP INDEX users_clerk_user;
ALTER TABLE users DROP COLUMN clerk_user_id;
DROP INDEX workspaces_clerk_organization;
ALTER TABLE workspaces DROP COLUMN clerk_organization_id;

INSERT INTO users (id, login, name, created_at) VALUES ('member', 'designer', 'Designer', unixepoch() * 1000);
INSERT INTO workspaces (id, name, created_at) VALUES ('workspace', 'Designs', unixepoch() * 1000);
INSERT INTO members (workspace_id, user_id, role, created_at) VALUES ('workspace', 'member', 'owner', unixepoch() * 1000);
