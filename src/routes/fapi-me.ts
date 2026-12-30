import type { RouteContext, Context, AppEnv } from "../framework/index.js";
import { generateClerkId, nowUnix } from "../helpers.js";
import { clerkError, clerkApiTokenVersion, deleteUserCascade, userResponse } from "../route-helpers.js";
import { getClerkStore } from "../store.js";
import { dispatchClerkEvent } from "../webhook-events.js";
import type { ClerkEmailAddress, ClerkUser } from "../entities.js";
import {
  resolveClient,
  touchClient,
  writeClientCredentials,
  reloadClient,
  type ResolvedClient,
} from "./fapi-client.js";
import { fapiResponse, buildSessionJson, fapiUserJson, fapiEmailAddressJson } from "./fapi-serializers.js";
import { EMULATE_EMAIL_CODE, fapiFormError, readFapiBody } from "./fapi-request.js";

// The `/me` half of the Frontend API: the endpoints clerk-js calls for the
// signed-in user rather than for a client. These are what `UserProfile` (and
// its account page) needs: read the user, rename it, manage its email
// addresses, and list/revoke its sessions.
//
// Every route resolves the user from the session on the request —
// clerk-js appends `_clerk_session_id` to all non-client FAPI paths, and a
// request that omits it falls back to the client's last active session.

interface MeContext {
  user: ClerkUser;
  emails: ClerkEmailAddress[];
}

export function fapiMeRoutes({ app, store, webhooks, baseUrl }: RouteContext): void {
  const cs = getClerkStore(store);

  const respond = async (c: Context<AppEnv>, resolved: ResolvedClient, response: unknown) => {
    writeClientCredentials(c, store, resolved);
    return c.json(
      await fapiResponse(response, store, baseUrl, resolved.client, clerkApiTokenVersion(c)),
    );
  };

  const unauthenticated = (c: Context<AppEnv>) =>
    clerkError(c, 401, "authentication_invalid", "Unauthenticated");

  const currentUser = (c: Context<AppEnv>, resolved: ResolvedClient): MeContext | null => {
    const sessionId = c.req.query("_clerk_session_id") ?? reloadClient(store, resolved.client).last_active_session_id;
    const session = sessionId ? cs.sessions.findOneBy("clerk_id", sessionId) : undefined;
    if (!session || session.status !== "active") return null;
    const user = cs.users.findOneBy("clerk_id", session.user_id);
    if (!user) return null;
    return { user, emails: cs.emailAddresses.findBy("user_id", user.clerk_id) };
  };

  const userJson = (me: MeContext) => fapiUserJson(store, me.user, me.emails);

  // GET /v1/me — the signed-in user. clerk-js normally reads the user off the
  // client payload; `user.reload()` and anything else that re-fetches lands here.
  const readMe = async (c: Context<AppEnv>) => {
    const resolved = resolveClient(c, store);
    const me = currentUser(c, resolved);
    if (!me) return unauthenticated(c);
    return respond(c, resolved, userJson(me));
  };

  // clerk-js addresses a resource read at pathRoot + "/" + id, so a user reload
  // is GET /v1/me/<user id> rather than GET /v1/me.
  app.get("/v1/me/:userId", async (c) => {
    const resolved = resolveClient(c, store);
    const me = currentUser(c, resolved);
    if (!me) return unauthenticated(c);
    if (c.req.param("userId") !== me.user.clerk_id) return clerkError(c, 404, "RESOURCE_NOT_FOUND", "User not found");
    return respond(c, resolved, userJson(me));
  });

  // PATCH /v1/me — what the profile form posts when the name changes, and what
  // the emails section posts to make an address primary.
  const updateMe = async (c: Context<AppEnv>) => {
    const resolved = resolveClient(c, store);
    const me = currentUser(c, resolved);
    if (!me) return unauthenticated(c);

    const body = await readFapiBody(c);
    const now = nowUnix();
    const patch: Partial<ClerkUser> = { updated_at_unix: now };

    for (const field of ["first_name", "last_name", "username"] as const) {
      if (body[field] !== undefined) patch[field] = body[field].trim() === "" ? null : body[field].trim();
    }

    if (body.primary_email_address_id !== undefined) {
      const email = me.emails.find((e) => e.email_id === body.primary_email_address_id);
      if (!email) {
        return fapiFormError(c, "form_param_value_invalid", "That email address does not belong to this user.");
      }
      for (const other of me.emails) {
        cs.emailAddresses.update(other.id, { is_primary: other.email_id === email.email_id, updated_at_unix: now });
      }
      patch.primary_email_address_id = email.email_id;
    }

    cs.users.update(me.user.id, patch);
    const updated = cs.users.findOneBy("clerk_id", me.user.clerk_id)!;
    const emails = cs.emailAddresses.findBy("user_id", me.user.clerk_id);
    dispatchClerkEvent(webhooks, "user.updated", userResponse(updated, emails));
    // The profile form reads the result back off `response`.
    return respond(c, resolved, fapiUserJson(store, updated, emails));
  };

  // DELETE /v1/me — "Delete account" at the bottom of the profile.
  const deleteMe = async (c: Context<AppEnv>) => {
    const resolved = resolveClient(c, store);
    const me = currentUser(c, resolved);
    if (!me) return unauthenticated(c);

    const userId = me.user.clerk_id;
    deleteUserCascade(cs, userId);
    touchClient(store, resolved.client, { last_active_session_id: null });
    dispatchClerkEvent(webhooks, "user.deleted", { id: userId, deleted: true });
    return respond(c, resolved, { object: "user", id: userId, deleted: true });
  };

  // clerk-js sends PATCH/DELETE as POST with `?_method=` (a Safari CORS
  // workaround), so route on the effective method.
  const meRootHandler = async (c: Context<AppEnv>) => {
    switch ((c.req.query("_method") ?? c.req.method).toUpperCase()) {
      case "GET":
        return readMe(c);
      case "PATCH":
        return updateMe(c);
      case "DELETE":
        return deleteMe(c);
      default:
        return clerkError(c, 405, "method_not_allowed", "Method not allowed");
    }
  };
  app.get("/v1/me", meRootHandler);
  app.post("/v1/me", meRootHandler);
  app.patch("/v1/me", meRootHandler);
  app.delete("/v1/me", meRootHandler);

  // GET /v1/me/sessions/active — the active-devices list on the security page.
  // Unlike the rest of FAPI this endpoint returns a bare array of sessions.
  app.get("/v1/me/sessions/active", async (c) => {
    const resolved = resolveClient(c, store);
    const me = currentUser(c, resolved);
    if (!me) return unauthenticated(c);

    const sessions = cs.sessions.findBy("user_id", me.user.clerk_id).filter((s) => s.status === "active");
    const json = await Promise.all(
      sessions.map((s) => buildSessionJson(store, baseUrl, s, clerkApiTokenVersion(c))),
    );
    writeClientCredentials(c, store, resolved);
    return c.json(json);
  });

  // POST /v1/me/sessions/:sessionId/revoke — "sign out of this device".
  app.post("/v1/me/sessions/:sessionId/revoke", async (c) => {
    const resolved = resolveClient(c, store);
    const me = currentUser(c, resolved);
    if (!me) return unauthenticated(c);

    const sessionId = c.req.param("sessionId");
    const session = cs.sessions.findOneBy("clerk_id", sessionId);
    if (!session || session.user_id !== me.user.clerk_id) {
      return clerkError(c, 404, "RESOURCE_NOT_FOUND", "Session not found");
    }

    const ended = cs.sessions.update(session.id, { status: "ended", updated_at_unix: nowUnix() })!;
    touchClient(store, resolved.client);
    return respond(c, resolved, await buildSessionJson(store, baseUrl, ended, clerkApiTokenVersion(c)));
  });

  // POST /v1/me/email_addresses — add an email address. It starts unverified,
  // like Clerk's: the code flow below is what marks it verified.
  const createEmailHandler = async (c: Context<AppEnv>) => {
    const resolved = resolveClient(c, store);
    const me = currentUser(c, resolved);
    if (!me) return unauthenticated(c);

    const body = await readFapiBody(c);
    const email = (body.email_address ?? "").trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      return fapiFormError(c, "form_identifier_invalid", "Enter a valid email address.");
    }
    if (cs.emailAddresses.findOneBy("email_address", email) || cs.users.findOneBy("username", email)) {
      return fapiFormError(c, "form_identifier_exists", "That email address is taken.");
    }

    const now = nowUnix();
    const created = cs.emailAddresses.insert({
      email_id: generateClerkId("idn_"),
      email_address: email,
      user_id: me.user.clerk_id,
      verification_status: "unverified",
      verification_strategy: "email_code",
      is_primary: false,
      reserved: false,
      created_at_unix: now,
      updated_at_unix: now,
    });
    dispatchClerkEvent(webhooks, "user.updated", userResponse(me.user, cs.emailAddresses.findBy("user_id", me.user.clerk_id)));
    return respond(c, resolved, fapiEmailAddressJson(created));
  };
  app.post("/v1/me/email_addresses", createEmailHandler);
  // The EmailAddress resource is created at pathRoot + "/", so clerk-js posts
  // /v1/me/email_addresses/ with a trailing slash; Hono treats the two as
  // distinct paths.
  app.post("/v1/me/email_addresses/", createEmailHandler);

  const emailForUser = (c: Context<AppEnv>, me: MeContext): ClerkEmailAddress | null => {
    const emailId = c.req.param("emailId");
    return me.emails.find((e) => e.email_id === emailId) ?? null;
  };

  // POST /v1/me/email_addresses/:id/prepare_verification — "send the code".
  // Nothing is sent: the emulator accepts the fixed code EMULATE_EMAIL_CODE.
  app.post("/v1/me/email_addresses/:emailId/prepare_verification", async (c) => {
    const resolved = resolveClient(c, store);
    const me = currentUser(c, resolved);
    if (!me) return unauthenticated(c);

    const email = emailForUser(c, me);
    if (!email) return clerkError(c, 404, "RESOURCE_NOT_FOUND", "Email address not found");

    const body = await readFapiBody(c);
    const updated = cs.emailAddresses.update(email.id, {
      verification_strategy: body.strategy || "email_code",
      updated_at_unix: nowUnix(),
    })!;
    return respond(c, resolved, fapiEmailAddressJson(updated));
  });

  // POST /v1/me/email_addresses/:id/attempt_verification — the code the person
  // typed. The emulator takes it whether or not prepare_verification ran first.
  app.post("/v1/me/email_addresses/:emailId/attempt_verification", async (c) => {
    const resolved = resolveClient(c, store);
    const me = currentUser(c, resolved);
    if (!me) return unauthenticated(c);

    const email = emailForUser(c, me);
    if (!email) return clerkError(c, 404, "RESOURCE_NOT_FOUND", "Email address not found");

    const body = await readFapiBody(c);
    if (body.code !== EMULATE_EMAIL_CODE) {
      return fapiFormError(c, "form_code_incorrect", "Incorrect code. Try again.");
    }

    const verified = cs.emailAddresses.update(email.id, {
      verification_status: "verified",
      verification_strategy: "email_code",
      updated_at_unix: nowUnix(),
    })!;
    dispatchClerkEvent(webhooks, "user.updated", userResponse(me.user, cs.emailAddresses.findBy("user_id", me.user.clerk_id)));
    return respond(c, resolved, fapiEmailAddressJson(verified));
  });

  // DELETE /v1/me/email_addresses/:id — remove an address. The primary address
  // cannot be removed (Clerk refuses too): promote another one first.
  const deleteEmailHandler = async (c: Context<AppEnv>) => {
    const resolved = resolveClient(c, store);
    const me = currentUser(c, resolved);
    if (!me) return unauthenticated(c);

    const email = emailForUser(c, me);
    if (!email) return clerkError(c, 404, "RESOURCE_NOT_FOUND", "Email address not found");
    if (email.is_primary) {
      return fapiFormError(
        c,
        "form_param_value_invalid",
        "You cannot delete your primary email address. Set another address as primary first.",
      );
    }

    cs.emailAddresses.delete(email.id);
    dispatchClerkEvent(webhooks, "user.updated", userResponse(me.user, cs.emailAddresses.findBy("user_id", me.user.clerk_id)));
    return respond(c, resolved, { object: "email_address", id: email.email_id, deleted: true });
  };
  app.delete("/v1/me/email_addresses/:emailId", deleteEmailHandler);
  app.post("/v1/me/email_addresses/:emailId", deleteEmailHandler);
}
