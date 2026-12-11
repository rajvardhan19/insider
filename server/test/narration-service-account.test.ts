import { afterEach, describe, expect, it, vi } from "vitest";
import { createVerify, generateKeyPairSync } from "node:crypto";
import {
  parseServiceAccount,
  RETRY_MS,
  serviceAccountTokens,
  signedAssertion,
} from "../src/narration/googleAuth.js";
import {
  createNarrator,
  selectBackend,
  type NarrationRequest,
} from "../src/narration/narrator.js";

// The deployed build renews Vertex tokens from a service-account key (risk R10:
// a gcloud user token lasts about an hour). A test key, generated here.
const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const key = {
  type: "service_account",
  client_email: "insider-anchor@course-project-123.iam.gserviceaccount.com",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  token_uri: "https://oauth2.googleapis.com/token",
};
const account = parseServiceAccount(JSON.stringify(key));
const tokenReply = (token: string, expiresIn = 3600) =>
  new Response(JSON.stringify({ access_token: token, expires_in: expiresIn }));
const decode = (part: string) =>
  JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
afterEach(() => vi.useRealTimers());

describe("service-account tokens for Vertex AI", () => {
  it("signs an RS256 assertion for the cloud-platform scope, valid one hour", () => {
    const jwt = signedAssertion(account, 1_000_000);
    const [header, claims, signature] = jwt.split(".");
    expect(decode(header)).toEqual({ alg: "RS256", typ: "JWT" });
    expect(decode(claims)).toEqual({
      iss: key.client_email,
      scope: "https://www.googleapis.com/auth/cloud-platform",
      aud: "https://oauth2.googleapis.com/token",
      iat: 1_000_000,
      exp: 1_003_600,
    });
    const verifier = createVerify("RSA-SHA256");
    verifier.update(`${header}.${claims}`);
    expect(
      verifier.verify(publicKey, Buffer.from(signature, "base64url")),
    ).toBe(true);
  });

  it("rejects malformed keys without echoing them, and other token hosts", () => {
    expect(() => parseServiceAccount("not json SECRET")).toThrow(
      /^GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON\.$/,
    );
    expect(() =>
      parseServiceAccount(JSON.stringify({ ...key, type: "user" })),
    ).toThrow(/not a Google service-account key/);
    expect(() =>
      parseServiceAccount(
        JSON.stringify({ ...key, token_uri: "https://example.com/token" }),
      ),
    ).toThrow(/not a Google service-account key/);
  });

  it("gets a token, renews it before expiry, and retries after a failure", async () => {
    vi.useFakeTimers();
    let clock = 0;
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(tokenReply("t1"))
      .mockResolvedValueOnce(new Response("denied", { status: 403 }))
      .mockResolvedValueOnce(tokenReply("t2"));
    const tokens = serviceAccountTokens(account, transport, () => clock);
    expect(tokens.current()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(0);
    expect(tokens.current()).toBe("t1");
    const [url, init] = transport.mock.calls[0];
    expect(url).toBe("https://oauth2.googleapis.com/token");
    const form = new URLSearchParams(init!.body as URLSearchParams);
    expect(form.get("grant_type")).toBe(
      "urn:ietf:params:oauth:grant-type:jwt-bearer",
    );
    // Renewal is due 5 minutes before the hour; it fails once, then succeeds.
    clock = 55 * 60_000;
    await vi.advanceTimersByTimeAsync(55 * 60_000);
    expect(transport).toHaveBeenCalledTimes(2);
    expect(tokens.current()).toBe("t1");
    clock += RETRY_MS;
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(transport).toHaveBeenCalledTimes(3);
    expect(tokens.current()).toBe("t2");
    tokens.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reports no token once the last one has expired unrenewed", async () => {
    vi.useFakeTimers();
    let clock = 0;
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(tokenReply("t1", 600))
      .mockRejectedValue(new Error("offline"));
    const tokens = serviceAccountTokens(account, transport, () => clock);
    await vi.advanceTimersByTimeAsync(0);
    expect(tokens.current()).toBe("t1");
    clock = 600_000;
    expect(tokens.current()).toBeUndefined();
    tokens.stop();
  });
});

describe("the anchor on Vertex AI with a service account", () => {
  const env = {
    NARRATION_PROVIDER: "vertex",
    GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify(key),
    GOOGLE_CLOUD_PROJECT: "course-project-123",
    GOOGLE_CLOUD_LOCATION: "global",
    COURSE_MODEL: "gemini-3-flash-preview",
  };
  const request: NarrationRequest = {
    kind: "round",
    facts: { insider: "Ana", direction: "UP" },
  };
  const signal = () => new AbortController().signal;

  it("is configured without a user token, and building it contacts nobody", () => {
    const transport = vi.fn<typeof fetch>();
    const backend = selectBackend(env, transport);
    expect(backend).toMatchObject({
      configured: true,
      auth: "service_account",
    });
    expect(transport).not.toHaveBeenCalled();
  });

  it("falls back until a token is ready, then sends it as the bearer", async () => {
    const transport = vi.fn<typeof fetch>(async (url) =>
      String(url).startsWith("https://oauth2.googleapis.com/")
        ? tokenReply("sa-token")
        : new Response(
            JSON.stringify({
              candidates: [
                {
                  finishReason: "STOP",
                  content: { parts: [{ text: "Ana called it." }] },
                },
              ],
            }),
          ),
    );
    const narrator = createNarrator(env, transport);
    expect(await narrator.generate(request, signal())).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await narrator.generate(request, signal())).toBe("Ana called it.");
    const call = transport.mock.calls.find(([url]) =>
      String(url).includes("aiplatform"),
    )!;
    expect((call[1]!.headers as Record<string, string>).Authorization).toBe(
      "Bearer sa-token",
    );
  });
});
