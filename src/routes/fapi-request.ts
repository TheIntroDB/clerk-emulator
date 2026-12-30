import type { Context, AppEnv } from "../framework/index.js";

// clerk-js posts FAPI bodies as application/x-www-form-urlencoded (with a JSON
// fallback), so every FAPI route that takes input reads it through here.
export async function readFapiBody(c: Context<AppEnv>): Promise<Record<string, string>> {
  const contentType = c.req.header("Content-Type") ?? "";
  if (contentType.includes("application/json")) {
    try {
      const parsed = (await c.req.json()) as Record<string, unknown>;
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) if (typeof v === "string") out[k] = v;
      return out;
    } catch {
      return {};
    }
  }
  try {
    const raw = await c.req.text();
    return Object.fromEntries(new URLSearchParams(raw));
  } catch {
    return {};
  }
}

// FAPI form-validation error envelope (HTTP 422), as clerk-js expects.
export function fapiFormError(c: Context<AppEnv>, code: string, message: string) {
  return c.json({ errors: [{ code, message, long_message: message }], meta: {} }, 422);
}

// Fixed verification codes for the emulator (mirrors Clerk's test-mode 424242
// convention). Nothing is delivered: the code is always the same, and it is
// documented in docs/testing.md so a person signing in locally knows it.
export const EMULATE_EMAIL_CODE = "424242";
export const EMULATE_TOTP_CODE = "424242";
