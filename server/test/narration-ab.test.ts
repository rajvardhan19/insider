import { afterEach, describe, expect, it, vi } from "vitest";
import { io, type Socket } from "socket.io-client";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import type { Ack, Action, PlayerView } from "@insider/shared";
import { createApp } from "../src/app.js";
import type { NarrationProvider } from "../src/narration/narrator.js";
import {
  armFor,
  parseNarrationMode,
  type NarrationMode,
  type RevealTrace,
} from "../src/narration/trace.js";

let app: ReturnType<typeof createApp> | undefined, url: string, now: number;
const clients: Socket[] = [];
const views = new Map<Socket, PlayerView>();
const generate = vi.fn<NarrationProvider["generate"]>();
const traces: RevealTrace[] = [];
const AI_LINE = "Breaking: the desk saw that coming.";

async function start(mode: NarrationMode) {
  now = 1000;
  traces.length = 0;
  generate.mockReset().mockResolvedValue(AI_LINE);
  app = createApp({
    rooms: {
      narrator: { generate },
      narrationMode: mode,
      trace: (t) => traces.push(structuredClone(t)),
      now: () => now,
      hostGraceMs: 100,
      emptyGraceMs: 500,
      sweepMs: 60000,
    },
  });
  const server = app;
  await new Promise<void>((resolve, reject) => {
    server.http.once("error", reject);
    server.http.listen(0, "127.0.0.1", resolve);
  });
  url = `http://127.0.0.1:${(server.http.address() as AddressInfo).port}`;
}
afterEach(async () => {
  clients.splice(0).forEach((s) => s.disconnect());
  views.clear();
  await app?.close();
  app = undefined;
});
async function connect() {
  const s = io(url, {
    autoConnect: false,
    forceNew: true,
    transports: ["websocket"],
  });
  clients.push(s);
  s.on("state", (v: PlayerView) => views.set(s, v));
  await new Promise<void>((resolve, reject) => {
    s.once("connect", resolve);
    s.once("connect_error", reject);
    s.connect();
  });
  return s;
}
const enter = (s: Socket, input: unknown) =>
  s.timeout(2000).emitWithAck("entry", input) as Promise<Ack>;
const command = (s: Socket, action: Action) =>
  s.timeout(2000).emitWithAck("command", {
    commandId: randomUUID(),
    gameId: views.get(s)?.gameId ?? null,
    roundId: views.get(s)?.round ?? 0,
    action,
  }) as Promise<Ack>;
async function until(predicate: () => boolean) {
  for (let i = 0; i < 80 && !predicate(); i++)
    await new Promise((r) => setTimeout(r, 5));
  expect(predicate()).toBe(true);
}

/** Two humans; plays `rounds` rounds to REVEAL, then ends each reveal. */
async function play(rounds: number, react = false) {
  const host = await connect();
  const created = await enter(host, { type: "create", name: "Maya" });
  if (!created.ok) throw new Error(created.message);
  const guest = await connect();
  await enter(guest, { type: "join", name: "Leo", code: created.code });
  await command(host, { type: "start" });
  const seen: PlayerView[] = [];
  for (let r = 1; r <= rounds; r++) {
    await until(
      () => views.get(host)?.phase === "TIP" && views.get(host)?.round === r,
    );
    const v = views.get(host)!;
    const [insider, guesser] =
      v.insiderId === v.me ? [host, guest] : [guest, host];
    await command(insider, { type: "tip", direction: "UP", strong: false });
    await until(() => views.get(guesser)?.phase === "GUESS");
    await command(guesser, {
      type: "guess",
      direction: "UP",
      stake: 100,
      callShark: false,
    });
    await until(() => views.get(host)?.phase === "REVEAL");
    await new Promise((resolve) => setTimeout(resolve, 15));
    if (react) {
      await command(host, { type: "reaction", emoji: "laugh" });
      await command(guest, { type: "reaction", emoji: "tomato" });
    }
    seen.push(structuredClone(views.get(guesser)!));
    now = views.get(host)!.phaseEndsAt;
    app!.rooms.sweep();
    await until(() => views.get(host)?.phase !== "REVEAL");
  }
  return { host, guest, seen };
}

describe("narration mode", () => {
  it("parses the three modes and rejects anything else", () => {
    expect(parseNarrationMode(undefined)).toBe("ai");
    expect(parseNarrationMode(" Alternate ")).toBe("alternate");
    expect(parseNarrationMode("template")).toBe("template");
    expect(() => parseNarrationMode("sometimes")).toThrow(/NARRATION_AB/);
  });
  it("alternates by round and keeps the Closing Bell on the AI arm", () => {
    expect([1, 2, 3, 4].map((r) => armFor("alternate", r, "round"))).toEqual([
      "ai",
      "template",
      "ai",
      "template",
    ]);
    expect(armFor("alternate", 6, "closing")).toBe("ai");
    expect(armFor("template", 1, "round")).toBe("template");
    expect(armFor("ai", 2, "round")).toBe("ai");
  });
});

describe("blind A/B reveals", () => {
  it("asks the model only on odd rounds and traces both arms", async () => {
    await start("alternate");
    const { seen } = await play(2);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(seen[0].result!.narration).toBe(AI_LINE);
    expect(seen[1].result!.narration).not.toBe(AI_LINE);
    expect(traces.map((t) => [t.round, t.arm, t.source, t.outcome])).toEqual([
      [1, "ai", "ai", "shown"],
      [2, "template", "template", "template_arm"],
    ]);
    expect(traces[0].latencyMs).toBeGreaterThanOrEqual(0);
    expect(traces[1].latencyMs).toBeNull();
  });

  it("changes coins only by the scored result, on both arms", async () => {
    await start("alternate");
    const { seen } = await play(2);
    let coins = new Map(seen[0].players.map((p) => [p.id, 1000]));
    for (const view of seen) {
      for (const out of view.result!.outcomes) {
        const player = view.players.find((p) => p.id === out.playerId)!;
        expect(player.coins - coins.get(out.playerId)!).toBe(out.delta);
      }
      coins = new Map(view.players.map((p) => [p.id, p.coins]));
    }
  });

  it("never tells players which arm a reveal used", async () => {
    await start("alternate");
    const { seen } = await play(2);
    for (const view of seen) {
      const text = JSON.stringify(view);
      expect(text).not.toMatch(/"arm"|template_arm|"source"/);
    }
  });

  it("counts reactions per reveal and records no names or narration text", async () => {
    await start("alternate");
    await play(1, true);
    expect(traces).toHaveLength(1);
    expect(traces[0].reactions).toEqual({ tomato: 1, laugh: 1, shark: 0 });
    expect(traces[0]).toMatchObject({ humans: 2, bots: 0, kind: "round" });
    const text = JSON.stringify(traces);
    expect(text).not.toContain("Maya");
    expect(text).not.toContain("Leo");
    expect(text).not.toContain(AI_LINE);
  });

  it("records a failed model call as no_text and still shows the template", async () => {
    await start("ai");
    generate.mockResolvedValue(null);
    const { seen } = await play(1);
    expect(seen[0].result!.narration).toBeTruthy();
    expect(traces[0]).toMatchObject({
      arm: "ai",
      source: "template",
      outcome: "no_text",
    });
  });

  it("records invalid model text as invalid and never shows it", async () => {
    await start("ai");
    generate.mockResolvedValue("<b>markup</b> is not allowed");
    const { seen } = await play(1);
    expect(seen[0].result!.narration).not.toContain("markup");
    expect(traces[0].outcome).toBe("invalid");
  });
});
