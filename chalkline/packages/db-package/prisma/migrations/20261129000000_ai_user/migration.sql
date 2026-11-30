-- The account AI-made shapes are credited to. The id is AI_USER_ID in
-- @repo/backend-common/generation; change both together.
--
-- Nobody can act as it: no password (sign-in refuses those), not a guest (the
-- sweep and claim never touch it), and no token is ever issued for it. The
-- space in the username is something sign-up's validator rejects, so no real
-- account can already hold the name.
INSERT INTO "User" ("id", "username", "email", "password", "isGuest", "photo", "createdAt")
VALUES ('00000000-0000-4000-8000-00000000a1a1', 'ChalkLine AI', NULL, NULL, false, 'pixel-art/01', NOW())
ON CONFLICT ("id") DO NOTHING;
