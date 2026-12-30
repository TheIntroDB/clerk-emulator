import { join } from "node:path";
import { decodeJwt } from "jose";
import { describe, expect, it } from "vitest";
import { Hono, Store, WebhookDispatcher, authMiddleware, type TokenMap } from "../framework/index.js";
import { clerkPlugin, getClerkStore, presetPath, readPreset, seedFromConfig, type ClerkSeedConfig } from "../index.js";

// The TheIntroDB preset is a reviewed seed file, so these tests fail loudly if
// it drifts: the ids are referenced by the API's ADMIN/MOD allowlists and the
// metadata is what the web's mod gates read.

const base = "http://localhost:4300";

function createPresetApp(config: ClerkSeedConfig) {
  const store = new Store();
  const webhooks = new WebhookDispatcher();
  const tokenMap: TokenMap = new Map();
  tokenMap.set("***", { login: "admin", id: 1, scopes: [] });

  const app = new Hono();
  app.use("*", authMiddleware(tokenMap));
  clerkPlugin.register(app as any, store, webhooks, base, tokenMap);
  // As the CLI does with --preset: seed the preset instead of the default fixtures.
  seedFromConfig(store, base, config);
  return { app, store };
}

async function signIn(app: Hono, identifier: string, password: string) {
  const res = await app.request("/v1/client/sign_ins", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier, password }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as {
    response: Record<string, unknown>;
    client: { sessions: Array<Record<string, unknown>>; last_active_session_id: string | null };
  };
}

describe("presets/theintrodb.json", () => {
  it("resolves by name from the repo's presets/ directory", () => {
    expect(presetPath("theintrodb")).toBe(join(process.cwd(), "presets", "theintrodb.json"));
  });

  it("says which paths it tried when the name is unknown", () => {
    expect(() => readPreset("nope")).toThrow(/presets\/nope\.json/);
  });
});

describe("TheIntroDB preset", () => {
  const { config } = readPreset("theintrodb");

  it("seeds the four documented users with fixed ids", () => {
    const { store } = createPresetApp(config);
    const cs = getClerkStore(store);
    const users = cs.users.all().map((u) => u.clerk_id).sort();
    expect(users).toEqual([
      "user_theintrodb_locked",
      "user_theintrodb_mod",
      "user_theintrodb_user1",
      "user_theintrodb_user2",
    ]);
  });

  it("gives the moderator publicMetadata.mod and nobody else", () => {
    const { store } = createPresetApp(config);
    const cs = getClerkStore(store);
    for (const user of cs.users.all()) {
      const expected = user.clerk_id === "user_theintrodb_mod" ? { mod: true } : {};
      expect(user.public_metadata).toEqual(expected);
    }
  });

  it("seeds the limited user as locked", () => {
    const { store } = createPresetApp(config);
    const user = getClerkStore(store).users.findOneBy("clerk_id", "user_theintrodb_locked");
    expect(user?.locked).toBe(true);
    expect(getClerkStore(store).users.findOneBy("clerk_id", "user_theintrodb_mod")?.locked).toBe(false);
  });

  it("signs the moderator in through FAPI with publicMetadata.mod on the session", async () => {
    const { app } = createPresetApp(config);
    const { response, client } = await signIn(app, "mod@theintrodb.local", "theintrodb-mod");
    expect(response.status).toBe("complete");

    const session = client.sessions[0] as {
      user: Record<string, unknown>;
      last_active_token: { jwt: string };
    };
    expect((session.user as any).id).toBe("user_theintrodb_mod");
    expect(session.user.public_metadata).toEqual({ mod: true });

    // What the web actually reads after clerk-js hydrates user from the token.
    expect(decodeJwt(session.last_active_token.jwt).metadata).toEqual({ mod: true });
  });

  it("signs a plain user in with no mod metadata", async () => {
    const { app } = createPresetApp(config);
    const { client } = await signIn(app, "user1@theintrodb.local", "theintrodb-user1");
    const session = client.sessions[0] as { user: Record<string, unknown>; last_active_token: { jwt: string } };
    expect(session.user.public_metadata).toEqual({});
    expect(decodeJwt(session.last_active_token.jwt).metadata).toBeUndefined();
  });

  it("leaves the default fixtures alone when no preset is used", () => {
    const store = new Store();
    const webhooks = new WebhookDispatcher();
    clerkPlugin.register(new Hono() as any, store, webhooks, base, new Map());
    clerkPlugin.seed?.(store, base);
    expect(getClerkStore(store).users.all().map((u) => u.clerk_id)).not.toContain("user_theintrodb_mod");
  });
});
