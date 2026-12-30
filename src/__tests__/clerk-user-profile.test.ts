import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startClerkTestEmulator, type ClerkTestEmulator } from "./helpers.js";

// The FAPI/me surface is what `UserProfile` calls: read the signed-in user,
// rename it, manage its email addresses, list and revoke its sessions.

interface SignedIn {
  db: string;
  sessionId: string;
  client: Record<string, any>;
}

describe("Clerk plugin - FAPI /me (UserProfile surface)", () => {
  let emulator: ClerkTestEmulator;
  let alice: SignedIn;

  const fapi = (path: string, init: RequestInit = {}, db = alice?.db ?? "") =>
    fetch(`${emulator.url}${path}${path.includes("?") ? "&" : "?"}__clerk_db_jwt=${db}`, init);

  const post = (path: string, body: Record<string, string>, db?: string) =>
    fapi(
      path,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(body).toString(),
      },
      db,
    );

  async function signIn(identifier: string, password: string): Promise<SignedIn> {
    const devBrowser = (await (await fetch(`${emulator.url}/v1/dev_browser`, { method: "POST" })).json()) as { id: string };
    const res = await post("/v1/client/sign_ins", { identifier, password }, devBrowser.id);
    expect(res.ok).toBe(true);
    const body = (await res.json()) as { response: Record<string, any>; client: Record<string, any> };
    return { db: devBrowser.id, sessionId: body.response.created_session_id, client: body.client };
  }

  beforeAll(async () => {
    emulator = await startClerkTestEmulator();
    alice = await signIn("alice@example.com", "alice123");
  });

  afterAll(async () => {
    await emulator?.close();
  });

  it("GET /v1/me returns the signed-in user with its email addresses", async () => {
    const res = await fapi(`/v1/me?_clerk_session_id=${alice.sessionId}`);
    expect(res.ok).toBe(true);

    const { response: user, client } = (await res.json()) as { response: Record<string, any>; client: Record<string, any> };
    expect(user.object).toBe("user");
    expect(user.id).toMatch(/^user_/);
    expect(user.first_name).toBe("Alice");
    expect(user.last_name).toBe("Smith");

    expect(user.email_addresses).toHaveLength(1);
    const email = user.email_addresses[0];
    expect(email.email_address).toBe("alice@example.com");
    expect(email.verification.status).toBe("verified");
    expect(user.primary_email_address_id).toBe(email.id);

    // Fields UserProfile reads to decide what to render.
    expect(typeof user.has_image).toBe("boolean");
    expect(user.delete_self_enabled).toBe(true);
    expect(Array.isArray(user.organization_memberships)).toBe(true);
    expect(typeof user.created_at).toBe("number");

    // Reading /me refreshes the client payload clerk-js keeps in sync.
    expect(client.object).toBe("client");
    expect(client.last_active_session_id).toBe(alice.sessionId);
  });

  it("GET /v1/me/:userId serves the same record for the signed-in user", async () => {
    const res = await fapi(`/v1/me/user_alice?_clerk_session_id=${alice.sessionId}`);
    expect(res.status).toBe(404);

    const me = (await (await fapi(`/v1/me?_clerk_session_id=${alice.sessionId}`)).json()) as { response: { id: string } };
    const ok = await fapi(`/v1/me/${me.response.id}?_clerk_session_id=${alice.sessionId}`);
    expect(ok.ok).toBe(true);
    const body = (await ok.json()) as { response: { id: string; first_name: string } };
    expect(body.response.id).toBe(me.response.id);
    expect(body.response.first_name).toBe("Alice");
  });

  it("GET /v1/me is unauthenticated without a session", async () => {
    const devBrowser = (await (await fetch(`${emulator.url}/v1/dev_browser`, { method: "POST" })).json()) as { id: string };
    const res = await fapi("/v1/me", {}, devBrowser.id);
    expect(res.status).toBe(401);
    const body = (await res.json()) as { errors: Array<{ code: string }> };
    expect(body.errors[0].code).toBe("authentication_invalid");
  });

  it("PATCH /v1/me renames the user and the change reads back", async () => {
    // clerk-js posts mutations as POST ?_method=PATCH.
    const res = await post(`/v1/me?_clerk_session_id=${alice.sessionId}&_method=PATCH`, {
      first_name: "Grace",
      last_name: "Hopper",
    });
    expect(res.ok).toBe(true);
    const body = (await res.json()) as { response: Record<string, any> };
    expect(body.response.first_name).toBe("Grace");
    expect(body.response.last_name).toBe("Hopper");

    const reread = (await (await fapi(`/v1/me?_clerk_session_id=${alice.sessionId}`)).json()) as {
      response: Record<string, any>;
    };
    expect(reread.response.first_name).toBe("Grace");
    expect(reread.response.last_name).toBe("Hopper");

    // Emptying a field clears it rather than storing "".
    const cleared = await post(`/v1/me?_clerk_session_id=${alice.sessionId}&_method=PATCH`, { last_name: "" });
    expect(((await cleared.json()) as { response: Record<string, any> }).response.last_name).toBeNull();
  });

  it("email address round trip: add, prepare, verify with the fixed code, make primary", async () => {
    const created = await post(`/v1/me/email_addresses?_clerk_session_id=${alice.sessionId}`, {
      email_address: "grace@example.com",
    });
    expect(created.ok).toBe(true);
    const { response: email } = (await created.json()) as { response: Record<string, any> };
    expect(email.object).toBe("email_address");
    expect(email.email_address).toBe("grace@example.com");
    expect(email.verification.status).toBe("unverified");

    const prepared = await post(`/v1/me/email_addresses/${email.id}/prepare_verification`, {
      strategy: "email_code",
    });
    expect(prepared.ok).toBe(true);

    const wrong = await post(`/v1/me/email_addresses/${email.id}/attempt_verification`, { code: "000000" });
    expect(wrong.status).toBe(422);
    expect(((await wrong.json()) as { errors: Array<{ code: string }> }).errors[0].code).toBe("form_code_incorrect");

    const verified = await post(`/v1/me/email_addresses/${email.id}/attempt_verification`, { code: "424242" });
    expect(verified.ok).toBe(true);
    expect(((await verified.json()) as { response: Record<string, any> }).response.verification.status).toBe("verified");

    const promoted = await post(`/v1/me?_clerk_session_id=${alice.sessionId}&_method=PATCH`, {
      primary_email_address_id: email.id,
    });
    expect(promoted.ok).toBe(true);
    const body = (await promoted.json()) as { response: Record<string, any> };
    expect(body.response.primary_email_address_id).toBe(email.id);

    const reread = (await (await fapi(`/v1/me?_clerk_session_id=${alice.sessionId}`)).json()) as {
      response: Record<string, any>;
    };
    expect(reread.response.primary_email_address_id).toBe(email.id);
    expect(reread.response.email_addresses).toHaveLength(2);
  });

  it("rejects a duplicated address and an address that is not yours", async () => {
    const duplicate = await post(`/v1/me/email_addresses?_clerk_session_id=${alice.sessionId}`, {
      email_address: "bob@example.com",
    });
    expect(duplicate.status).toBe(422);
    expect(((await duplicate.json()) as { errors: Array<{ code: string }> }).errors[0].code).toBe("form_identifier_exists");

    const foreign = await post(`/v1/me?_clerk_session_id=${alice.sessionId}&_method=PATCH`, {
      primary_email_address_id: "idn_not_mine",
    });
    expect(foreign.status).toBe(422);
    expect(((await foreign.json()) as { errors: Array<{ code: string }> }).errors[0].code).toBe("form_param_value_invalid");
  });

  it("deleting the primary email address is refused", async () => {
    const me = (await (await fapi(`/v1/me?_clerk_session_id=${alice.sessionId}`)).json()) as {
      response: { primary_email_address_id: string };
    };
    const res = await post(`/v1/me/email_addresses/${me.response.primary_email_address_id}?_method=DELETE`, {});
    expect(res.status).toBe(422);
  });

  it("GET /v1/me/sessions/active lists the session, and revoking it ends only that session", async () => {
    const second = await signIn("alice@example.com", "alice123");

    const res = await fapi(`/v1/me/sessions/active?_clerk_session_id=${second.sessionId}`, {}, second.db);
    expect(res.ok).toBe(true);
    // This endpoint answers with a bare array, unlike the rest of FAPI.
    const sessions = (await res.json()) as Array<Record<string, any>>;
    expect(Array.isArray(sessions)).toBe(true);
    expect(sessions.map((s) => s.id)).toContain(second.sessionId);
    const current = sessions.find((s) => s.id === second.sessionId)!;
    expect(current.object).toBe("session");
    expect(current.status).toBe("active");
    expect(current.user.id).toMatch(/^user_/);

    const revoked = await post(`/v1/me/sessions/${second.sessionId}/revoke`, {}, second.db);
    expect(revoked.ok).toBe(true);
    expect(((await revoked.json()) as { response: Record<string, any> }).response.status).toBe("ended");

    // The revoked session is signed out, the other one is untouched.
    expect((await fapi("/v1/me", {}, second.db)).status).toBe(401);
    expect((await fapi(`/v1/me?_clerk_session_id=${alice.sessionId}`, {}, alice.db)).ok).toBe(true);
  });

  it("DELETE /v1/me removes the user and its sessions", async () => {
    const res = await post(`/v1/me?_clerk_session_id=${alice.sessionId}&_method=DELETE`, {});
    expect(res.ok).toBe(true);
    const body = (await res.json()) as { response: Record<string, unknown> };
    expect(body.response).toEqual({ object: "user", id: expect.stringMatching(/^user_/), deleted: true });

    expect((await fapi(`/v1/me?_clerk_session_id=${alice.sessionId}`, {}, alice.db)).status).toBe(401);
  });

  it("state is in-memory: a new emulator starts from the seed again", async () => {
    const fresh = await startClerkTestEmulator();
    try {
      const devBrowser = (await (await fetch(`${fresh.url}/v1/dev_browser`, { method: "POST" })).json()) as { id: string };
      const signInRes = await fetch(`${fresh.url}/v1/client/sign_ins?__clerk_db_jwt=${devBrowser.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ identifier: "alice@example.com", password: "alice123" }).toString(),
      });
      const signInBody = (await signInRes.json()) as { response: { created_session_id: string } };

      const me = await fetch(
        `${fresh.url}/v1/me?__clerk_db_jwt=${devBrowser.id}&_clerk_session_id=${signInBody.response.created_session_id}`,
      );
      const body = (await me.json()) as { response: Record<string, any> };
      // Renamed and deleted on the first emulator; back to the seed here.
      expect(body.response.first_name).toBe("Alice");
      expect(body.response.email_addresses.map((e: any) => e.email_address)).toEqual(["alice@example.com"]);
    } finally {
      await fresh.close();
    }
  });
});
