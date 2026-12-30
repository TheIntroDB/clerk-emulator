---
"clerk-emulator": minor
---

Add `--preset <name>` (or `CLERK_PRESET`) to seed from a reviewed `presets/<name>.json`
committed to the repo, plus the `presets/theintrodb.json` preset: a moderator with
`publicMetadata.mod`, two plain contributors and a locked account, all with fixed Clerk
ids so an API's allowlist can reference them. `ClerkSeedConfig` users also accept
`banned` and `locked` now. Nothing changes without the flag.
