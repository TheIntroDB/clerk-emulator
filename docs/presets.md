# Presets

A preset is a [`ClerkSeedConfig`](../src/index.ts) committed to this repo under
[`presets/`](../presets), so local development starts from the same users every time
instead of each contributor inventing their own. It is the same JSON `--seed` accepts —
the flag only adds name resolution.

```bash
npx clerk-emulator --preset theintrodb      # presets/theintrodb.json
CLERK_PRESET=theintrodb npx clerk-emulator  # same, from the environment
npx clerk-emulator --preset ./presets/theintrodb.json  # or a path
```

A name is looked up in `./presets/<name>.json` (the current directory) and then in the
package's own `presets/` directory. `--preset` and `--seed` are mutually exclusive;
without either, the emulator seeds its default `alice`/`bob`/`mfa` fixtures exactly as
before.

## TheIntroDB preset

`presets/theintrodb.json` seeds the accounts `theintrodb-web` expects during local
development. Ids are fixed because the API's allowlists are keyed by Clerk user id.

| User | Clerk id | Email | Password | `publicMetadata` | Purpose |
|---|---|---|---|---|---|
| Moderator | `user_theintrodb_mod` | `mod@theintrodb.local` | `theintrodb-mod` | `{ "mod": true }` | Renders the mod/moderation UI (`VotePage`, `ShowPage`, `EpisodePage`, `MoviePage`, header all gate on `publicMetadata.mod === true`). |
| Contributor 1 | `user_theintrodb_user1` | `user1@theintrodb.local` | `theintrodb-user1` | `{}` | Submit/vote flows. |
| Contributor 2 | `user_theintrodb_user2` | `user2@theintrodb.local` | `theintrodb-user2` | `{}` | Auto-verify needs a consensus of **distinct** submitters before a row shows as accepted, so a second plain user is required to demonstrate that. |
| Locked | `user_theintrodb_locked` | `locked@theintrodb.local` | `theintrodb-locked` | `{}` | Seeded with Clerk's `locked: true`, for the web's "account limited / 403" path. |

Passwords are fixed so they can be written down here; they are local credentials for an
in-memory emulator that listens on your machine, nothing else.

### Start it for the web

```bash
cd clerk-emulator
npm ci && npm run build
node dist/cli.js --preset theintrodb          # http://localhost:4000
```

Then point `theintrodb-web` at it — the same process serves the Backend API and the
Frontend API (clerk-js):

```bash
# theintrodb-web/.env.local
VITE_CLERK_PUBLISHABLE_KEY=pk_test_ZW11bGF0ZS5leGFtcGxlLmNvbSQ
CLERK_SECRET_KEY=sk_test_emulate
CLERK_API_URL=http://localhost:4000
```

and forward the Frontend API path from Vite:

```ts
// vite.config.ts
server: {
  proxy: {
    "/__clerk": { target: "http://localhost:4000", changeOrigin: true, rewrite: (p) => p.replace(/^\/__clerk/, "") },
  },
},
```

```tsx
// main.tsx
<ClerkProvider publishableKey={...} proxyUrl="/__clerk" clerkJSVersion="6.17.0">
```

Sign in at the app with `mod@theintrodb.local` / `theintrodb-mod`. The publishable key
above is the emulator's default; if the app uses a different one, start the emulator with
`CLERK_PUBLISHABLE_KEY=<the app's key>` so the cookie names line up.

### API allowlists

The API authorises by Clerk user id, not by metadata, so give its process the same ids:

```bash
MOD_USER_IDS=user_theintrodb_mod
ADMIN_USER_IDS=user_theintrodb_mod   # if you also want admin ops
```

Note that the web's 403 message ("Your account may have been limited" / "has been
locked") is produced by the **API**, from its own lock on a user id — Clerk's `locked`
flag is only a marker here (the emulator's FAPI still lets a locked user sign in, so the
preset's locked account can reach that path). To see it end to end, lock
`user_theintrodb_locked` in your API seed, or sign in as `user1@theintrodb.local` and
have the API lock `user_theintrodb_user1`.

## Adding metadata to an existing user

The web reads `publicMetadata`, so metadata the preset does not set has to be written.
Either add `public_metadata` to the preset (it is read at boot) or patch a running
emulator with the Backend API and the secret key:

```bash
# merge one key into an existing user's public metadata
curl -s -X PATCH http://localhost:4000/v1/users/user_theintrodb_user1/metadata \
  -H "Authorization: Bearer sk_test_emulate" \
  -H "Content-Type: application/json" \
  -d '{"public_metadata":{"mod":true}}'
```

`PATCH /v1/users/:id` with a `public_metadata` object **replaces** it, while
`PATCH /v1/users/:id/metadata` merges — use the latter to add `mod` without dropping keys
you already set. The same user JSON is what `clerk-js` sees, so sign out and back in (or
reload) and the mod UI follows.

## Writing a preset

Copy `presets/theintrodb.json`, keep `clerk_id` fixed and readable (`user_<app>_<role>`),
give each account a stable email and password, and put whatever the app gates on into
`public_metadata`. `organizations`, `oauth_applications` and `webhooks` work the same way
as in a `--seed` file. Presets are reviewed like code because ids become API allowlist
entries.
