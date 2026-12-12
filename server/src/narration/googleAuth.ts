import { createSign } from "node:crypto";
import { z } from "zod";

/**
 * Service-account access tokens for Vertex AI on a long-running server (the
 * deployed build). A gcloud user token lasts about an hour (risk R10), so the
 * server signs its own OAuth assertion with a service-account key and renews the
 * token in the background. A reveal never waits for a token: until one is
 * ready, or after one expires unrenewed, the anchor falls back to the template.
 * The key and tokens are never logged or included in an error message.
 */
const TOKEN_HOST = "https://oauth2.googleapis.com/";
const serviceAccountSchema = z.object({
  type: z.literal("service_account"),
  client_email: z.string().email(),
  private_key: z.string().includes("PRIVATE KEY"),
  token_uri: z
    .string()
    .default(`${TOKEN_HOST}token`)
    .refine((uri) => uri.startsWith(TOKEN_HOST)),
});
export type ServiceAccount = z.infer<typeof serviceAccountSchema>;

export function parseServiceAccount(json: string): ServiceAccount {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON.");
  }
  const parsed = serviceAccountSchema.safeParse(data);
  if (!parsed.success)
    throw new Error(
      "GOOGLE_SERVICE_ACCOUNT_JSON is not a Google service-account key.",
    );
  return parsed.data;
}

const SCOPE = "https://www.googleapis.com/auth/cloud-platform";
const encode = (value: string | Buffer) =>
  Buffer.from(value).toString("base64url");

/** A signed RS256 JWT-bearer assertion, valid for one hour. */
export function signedAssertion(sa: ServiceAccount, nowSeconds: number) {
  const header = encode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = encode(
    JSON.stringify({
      iss: sa.client_email,
      scope: SCOPE,
      aud: sa.token_uri,
      iat: nowSeconds,
      exp: nowSeconds + 3600,
    }),
  );
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${claims}`);
  return `${header}.${claims}.${signer.sign(sa.private_key).toString("base64url")}`;
}

export interface TokenSource {
  /** The current token, or undefined if none is valid right now. */
  current(): string | undefined;
  stop(): void;
}

const tokenSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive(),
});
/** Renew this long before expiry; retry this soon after a failure. */
export const RENEW_EARLY_MS = 5 * 60_000;
export const RETRY_MS = 60_000;

export function serviceAccountTokens(
  sa: ServiceAccount,
  transport: typeof fetch = fetch,
  now: () => number = Date.now,
): TokenSource {
  let token: string | undefined,
    expiresAt = 0,
    timer: ReturnType<typeof setTimeout> | undefined,
    stopped = false;
  const schedule = (ms: number) => {
    if (stopped) return;
    timer = setTimeout(() => void refresh(), ms);
    timer.unref?.();
  };
  async function refresh() {
    try {
      const response = await transport(sa.token_uri, {
        method: "POST",
        // A redirect would resend the signed assertion to another host (G4QA-3).
        redirect: "error",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
          assertion: signedAssertion(sa, Math.floor(now() / 1000)),
        }),
      });
      const parsed = response.ok
        ? tokenSchema.safeParse(await response.json())
        : undefined;
      if (!parsed?.success) throw new Error("token refused");
      token = parsed.data.access_token;
      expiresAt = now() + parsed.data.expires_in * 1000;
      schedule(
        Math.max(RETRY_MS, parsed.data.expires_in * 1000 - RENEW_EARLY_MS),
      );
    } catch {
      schedule(RETRY_MS);
    }
  }
  void refresh();
  return {
    current: () => (token && now() < expiresAt - 30_000 ? token : undefined),
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}

// One renewal loop per key and transport, however often the backend is built.
const shared = new WeakMap<typeof fetch, Map<string, TokenSource>>();
export function sharedServiceAccountTokens(
  sa: ServiceAccount,
  transport: typeof fetch,
): TokenSource {
  let byKey = shared.get(transport);
  if (!byKey) shared.set(transport, (byKey = new Map()));
  const key = `${sa.client_email}\n${sa.private_key}`;
  let source = byKey.get(key);
  if (!source) byKey.set(key, (source = serviceAccountTokens(sa, transport)));
  return source;
}
