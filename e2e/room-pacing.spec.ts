/**
 * QA: bot pacing in rooms made with "Create a room" (O1: the student's
 * decision on agent-team/handoffs/2026-11-28-qa-to-tech-2.md, built in
 * 764fa40). With exactly one human, bots lock 6–15 s into GUESS, so GUESS
 * ends within 15 s of the human's lock-in. With two humans, or none (watch
 * mode), bots keep 40–75% of the 120 s window.
 *
 * Opt-in: runs only with QA_ROOM_PACING=1. It takes about 8 minutes, and its
 * games add records to the server's trace file, which would break the trace
 * check in solo-game.spec.ts if both ran against one server.
 *
 *   cd game && QA_ROOM_PACING=1 E2E_BASE_URL=http://127.0.0.1:3311 \
 *     QA_PREFIX=verify3-o1 npx playwright test -c e2e/playwright.config.ts \
 *     e2e/room-pacing.spec.ts
 *
 * Environment: E2E_BASE_URL; QA_PREFIX (evidence prefix in docs/qa/, default
 * "room-pacing"); QA_TWO_HUMAN_ROUNDS (rounds timed with two humans,
 * default 3).
 */
import {
  test,
  expect,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import type { PlayerView } from "@insider/shared";
import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../..");
const QA_DIR = join(REPO, "docs/qa");
const PREFIX = process.env.QA_PREFIX ?? "room-pacing";
const TWO_HUMAN_ROUNDS = Number(process.env.QA_TWO_HUMAN_ROUNDS ?? 3);
/** One human: bots lock 6–15 s into GUESS (rules.ts soloBotGuess*). */
const FAST_MIN_MS = 6_000;
const FAST_MAX_MS = 15_000;
/** Allowance for timer and broadcast jitter. */
const SLACK_MS = 500;
/** Two humans or none: bots lock at 40–75% of the GUESS window. */
const SLOW_MIN = 0.4;
const SLOW_MAX = 0.75;
const SLOW_SLACK = 0.005;
/** In this guessing turn the lone human waits before locking in. */
const SLOW_HUMAN_TURN = 2;
const SLOW_HUMAN_WAIT_MS = 18_000;

test.skip(process.env.QA_ROOM_PACING !== "1", "set QA_ROOM_PACING=1 to run");

type Frame = { at: number; view: PlayerView };
type Player = { context: BrowserContext; page: Page; frames: Frame[] };

/** Every "state" message the page receives (WebSocket or polling). */
function capture(page: Page) {
  const frames: Frame[] = [];
  const take = (payload: string) => {
    for (const packet of payload.split("\x1e")) {
      if (!packet.startsWith("42")) continue;
      const m = /^(\d*)(\[[\s\S]*)$/.exec(packet.slice(2));
      if (!m) continue;
      try {
        const data: unknown = JSON.parse(m[2]);
        if (
          Array.isArray(data) &&
          data[0] === "state" &&
          data[1] &&
          typeof data[1] === "object"
        )
          frames.push({ at: Date.now(), view: data[1] as PlayerView });
      } catch {
        /* not a JSON packet */
      }
    }
  };
  page.on("websocket", (ws) =>
    ws.on("framereceived", ({ payload }) => {
      if (typeof payload === "string") take(payload);
    }),
  );
  page.on("response", async (res) => {
    if (!res.url().includes("/socket.io/") || res.request().method() !== "GET")
      return;
    try {
      take(await res.text());
    } catch {
      /* body no longer available */
    }
  });
  return frames;
}

async function waitForView(
  frames: Frame[],
  pred: (v: PlayerView) => boolean,
  timeout: number,
  message: string,
): Promise<PlayerView> {
  let found: PlayerView | undefined;
  await expect
    .poll(
      () => {
        found = [...frames].reverse().find((f) => pred(f.view))?.view;
        return Boolean(found);
      },
      { timeout, message, intervals: [200] },
    )
    .toBe(true);
  return found!;
}

async function newPlayer(browser: Browser): Promise<Player> {
  const context = await browser.newContext();
  const page = await context.newPage();
  return { context, page, frames: capture(page) };
}

async function createRoom(p: Player, name: string) {
  await p.page.goto("/");
  await p.page.getByRole("button", { name: /Create a room/ }).click();
  const dialog = p.page.getByRole("dialog", {
    name: "Assemble your trading floor.",
  });
  await dialog.getByLabel("Your display name").fill(name);
  await dialog.getByRole("button", { name: /Create room/ }).click();
  return waitForView(
    p.frames,
    (v) => v.phase === "LOBBY",
    15_000,
    "the room was never created",
  );
}

async function addBots(p: Player, count: number) {
  for (let i = 0; i < count; i++) {
    const before = [...p.frames].reverse()[0].view.players.length;
    await p.page
      .getByRole("button", { name: /Add a bot to the table/ })
      .click();
    const dialog = p.page.getByRole("dialog", { name: "Choose your company." });
    await dialog.locator("button.bot-option:enabled").first().click();
    await waitForView(
      p.frames,
      (v) => v.phase === "LOBBY" && v.players.length === before + 1,
      10_000,
      "the bot never joined",
    );
  }
}

/** As the Insider, send the true direction as a normal tip. */
async function tip(p: Player, round: number) {
  const v = await waitForView(
    p.frames,
    (x) => x.round === round && x.phase === "TIP",
    10_000,
    `round ${round}: no TIP state for the human Insider`,
  );
  const panel = p.page.locator(".tip-panel");
  await expect(panel).toBeVisible();
  await panel
    .getByRole("button", {
      name: v.secrets!.direction === "UP" ? /BUY/ : /SELL/,
    })
    .click();
  await panel.locator("button.primary").click();
  await waitForView(
    p.frames,
    (x) => x.round === round && x.phase !== "TIP",
    10_000,
    `round ${round}: the tip never opened GUESS`,
  );
}

/** As a guesser, follow the tip with the smallest stake, after `waitMs`. */
async function guess(p: Player, round: number, waitMs = 0, shot?: string) {
  const v = await waitForView(
    p.frames,
    (x) => x.round === round && x.phase === "GUESS",
    75_000,
    `round ${round}: GUESS never opened`,
  );
  if (waitMs) await p.page.waitForTimeout(waitMs);
  const panel = p.page.locator(".guess-panel");
  await expect(panel).toBeVisible();
  await panel
    .getByRole("button", { name: v.tip!.direction, exact: true })
    .click();
  await panel.locator(".stake-row button").first().click();
  await panel.locator("button.primary").click();
  await waitForView(
    p.frames,
    (x) => x.round === round && Boolean(x.ownGuess),
    10_000,
    `round ${round}: the guess was never recorded`,
  );
  if (shot)
    await p.page.screenshot({ path: join(QA_DIR, shot), fullPage: true });
}

/** T8: in a fresh browser the roles card covers round 1 until "Got it". */
async function dismissRolesCard(p: Player) {
  const card = p.page.getByRole("dialog", { name: "Partner or Shark?" });
  await expect(card, "roles card in round 1").toBeVisible({ timeout: 10_000 });
  await card.getByRole("button", { name: "Got it" }).click();
  await expect(card).toBeHidden();
}

async function play(p: Player, round: number, waitMs = 0, shot?: string) {
  const v = await waitForView(
    p.frames,
    (x) => x.round === round && (x.phase === "TIP" || x.phase === "GUESS"),
    150_000,
    `round ${round} never opened`,
  );
  // Each test's contexts are fresh, and round 1 is their first.
  if (round === 1) await dismissRolesCard(p);
  if (v.insiderId === v.me) await tip(p, round);
  else await guess(p, round, waitMs, shot);
  return v.insiderId === v.me;
}

/**
 * Server-clock timings of one round's GUESS phase, in ms after it opened.
 * A guesser's lock-in is the first GUESS state showing them submitted; the
 * last one to lock in ends GUESS, so it is the REVEAL start. A human Insider
 * locks in with the tip, which opens GUESS (0 ms).
 */
function guessTimings(frames: Frame[], round: number) {
  const inRound = frames.filter((f) => f.view.round === round);
  const open = inRound.find((f) => f.view.phase === "GUESS")!.view;
  const reveal = inRound.find((f) => f.view.phase === "REVEAL")!.view;
  const start = open.phaseStartedAt;
  const windowMs = open.phaseEndsAt - open.phaseStartedAt;
  const lockOf = (id: string) => {
    if (id === open.insiderId) return 0;
    const f = inRound.find(
      (x) =>
        x.view.phase === "GUESS" &&
        x.view.players.find((p) => p.id === id)?.submitted,
    );
    return (f ? f.view.serverNow : reveal.phaseStartedAt) - start;
  };
  const insider = open.players.find((p) => p.id === open.insiderId)!;
  const humans = open.players.filter((p) => !p.bot);
  const botGuessers = open.players.filter(
    (p) => p.bot && p.id !== open.insiderId,
  );
  const humanLocks = Object.fromEntries(
    humans.map((p) => [p.name, lockOf(p.id)]),
  );
  const botLocks = Object.fromEntries(
    botGuessers.map((p) => [p.name, lockOf(p.id)]),
  );
  const guessMs = reveal.phaseStartedAt - start;
  const lastHumanLockMs = humans.length
    ? Math.max(...Object.values(humanLocks))
    : null;
  return {
    round,
    insider: insider.name,
    insiderIsBot: Boolean(insider.bot),
    windowMs,
    guessMs,
    humanLocks,
    lastHumanLockMs,
    guessAfterLastHumanLockMs:
      lastHumanLockMs === null ? null : guessMs - lastHumanLockMs,
    botLocks,
    botLockShareOfWindow: Object.fromEntries(
      Object.entries(botLocks).map(([n, ms]) => [
        n,
        +(ms / windowMs).toFixed(3),
      ]),
    ),
    endedByTimer: guessMs >= windowMs,
  };
}

const build = () =>
  execSync("git rev-parse --short HEAD", { cwd: REPO }).toString().trim();
const save = (name: string, data: unknown) =>
  writeFileSync(join(QA_DIR, name), `${JSON.stringify(data, null, 2)}\n`);

test("created room, one human and two bots: GUESS ends within 15 s of the lock-in", async ({
  browser,
}) => {
  test.setTimeout(15 * 60_000);
  mkdirSync(QA_DIR, { recursive: true });
  const human = await newPlayer(browser);
  const pageErrors: string[] = [];
  human.page.on("pageerror", (e) => pageErrors.push(e.message));
  const started = Date.now();
  await createRoom(human, "Solo Host");
  await addBots(human, 2);
  const lobby = [...human.frames].reverse()[0].view;
  expect(lobby.solo, "a created room, not Play solo").toBe(false);
  expect(lobby.players.filter((p) => !p.bot).length).toBe(1);
  await human.page.screenshot({
    path: join(QA_DIR, `${PREFIX}-one-human-lobby.png`),
    fullPage: true,
  });
  await human.page
    .getByRole("button", { name: /Ring the opening bell/ })
    .click();
  const first = await waitForView(
    human.frames,
    (v) => v.phase === "TIP" && v.round === 1,
    20_000,
    "the game never started",
  );
  const rounds: ReturnType<typeof guessTimings>[] = [];
  const waits: Record<number, number> = {};
  const problems: string[] = [];
  let guessTurn = 0;
  for (let n = 1; n <= first.totalRounds; n++) {
    const v = await waitForView(
      human.frames,
      (x) => x.round === n && (x.phase === "TIP" || x.phase === "GUESS"),
      150_000,
      `round ${n} never opened`,
    );
    if (v.insiderId !== v.me) guessTurn++;
    const waitMs =
      v.insiderId !== v.me && guessTurn === SLOW_HUMAN_TURN
        ? SLOW_HUMAN_WAIT_MS
        : 0;
    waits[n] = waitMs;
    await play(
      human,
      n,
      waitMs,
      v.insiderId !== v.me && guessTurn === 1
        ? `${PREFIX}-one-human-guess-locked.png`
        : undefined,
    );
    await waitForView(
      human.frames,
      (x) => x.round === n && x.phase === "REVEAL",
      140_000,
      `round ${n} never revealed`,
    );
    const t = guessTimings(human.frames, n);
    rounds.push(t);
    if (!(t.guessAfterLastHumanLockMs! <= FAST_MAX_MS + SLACK_MS))
      problems.push(
        `round ${n}: GUESS ended ${t.guessAfterLastHumanLockMs} ms after the human locked in`,
      );
    for (const [name, ms] of Object.entries(t.botLocks))
      if (
        !waitMs &&
        (ms < FAST_MIN_MS - SLACK_MS || ms > FAST_MAX_MS + SLACK_MS)
      )
        problems.push(`round ${n}: ${name} locked in ${ms} ms into GUESS`);
  }
  const fv = await waitForView(
    human.frames,
    (v) => v.phase === "FINAL",
    20_000,
    "FINAL never arrived",
  );
  await expect(human.page.locator(".final-page")).toBeVisible();
  await human.page.screenshot({
    path: join(QA_DIR, `${PREFIX}-one-human-final.png`),
    fullPage: true,
  });
  save(`${PREFIX}-one-human.json`, {
    build: build(),
    room: {
      solo: lobby.solo,
      humans: 1,
      bots: 2,
      totalRounds: first.totalRounds,
    },
    humanWaitBeforeLockMs: waits,
    rounds,
    gameMs: fv.phaseStartedAt - first.phaseStartedAt,
    testMs: Date.now() - started,
    problems,
    pageErrors,
  });
  await human.context.close();
  expect.soft(pageErrors, "uncaught page errors").toEqual([]);
  expect(problems, "one-human pacing").toEqual([]);
});

test("created room, two humans and two bots: bots keep 40–75% of the window", async ({
  browser,
}) => {
  test.setTimeout(15 * 60_000);
  mkdirSync(QA_DIR, { recursive: true });
  const host = await newPlayer(browser);
  const guest = await newPlayer(browser);
  const lobby = await createRoom(host, "Host QA");
  await addBots(host, 2);
  await guest.page.goto(`/r/${lobby.code}`);
  const seat = guest.page.getByRole("dialog", {
    name: "Your seat is waiting.",
  });
  await seat.getByLabel("Your display name").fill("Guest QA");
  await seat.getByRole("button", { name: /Take my seat/ }).click();
  const full = await waitForView(
    host.frames,
    (v) => v.phase === "LOBBY" && v.players.length === 4,
    15_000,
    "the guest never joined",
  );
  expect(full.players.filter((p) => !p.bot).length).toBe(2);
  await host.page.screenshot({
    path: join(QA_DIR, `${PREFIX}-two-human-lobby-host.png`),
    fullPage: true,
  });
  await guest.page.screenshot({
    path: join(QA_DIR, `${PREFIX}-two-human-lobby-guest.png`),
    fullPage: true,
  });
  await host.page
    .getByRole("button", { name: /Ring the opening bell/ })
    .click();
  const first = await waitForView(
    host.frames,
    (v) => v.phase === "TIP" && v.round === 1,
    20_000,
    "the game never started",
  );
  const rounds: ReturnType<typeof guessTimings>[] = [];
  const problems: string[] = [];
  const timed = Math.min(TWO_HUMAN_ROUNDS, first.totalRounds);
  for (let n = 1; n <= timed; n++) {
    await Promise.all([
      play(host, n),
      play(
        guest,
        n,
        0,
        n === 1 ? `${PREFIX}-two-human-guest-locked.png` : undefined,
      ),
    ]);
    await waitForView(
      host.frames,
      (x) => x.round === n && x.phase === "REVEAL",
      140_000,
      `round ${n} never revealed`,
    );
    const t = guessTimings(host.frames, n);
    rounds.push(t);
    for (const [name, share] of Object.entries(t.botLockShareOfWindow))
      if (share < SLOW_MIN - SLOW_SLACK || share > SLOW_MAX + SLOW_SLACK)
        problems.push(`round ${n}: ${name} locked at ${share} of the window`);
    if (t.endedByTimer) problems.push(`round ${n}: GUESS ran to the timer`);
  }
  save(`${PREFIX}-two-human.json`, {
    build: build(),
    room: {
      solo: full.solo,
      humans: 2,
      bots: 2,
      totalRounds: first.totalRounds,
    },
    roundsTimed: timed,
    rounds,
    problems,
  });
  await host.context.close();
  await guest.context.close();
  expect(problems, "two-human pacing").toEqual([]);
});

test("watch room (no human players): bots keep 40–75% of the window", async ({
  browser,
}) => {
  test.setTimeout(5 * 60_000);
  mkdirSync(QA_DIR, { recursive: true });
  const watcher = await newPlayer(browser);
  await watcher.page.goto("/");
  await watcher.page.getByRole("button", { name: /Watch bots play/ }).click();
  await watcher.page
    .getByRole("dialog", { name: "Build your bot matchup." })
    .getByRole("button", { name: /Start watching/ })
    .click();
  await waitForView(
    watcher.frames,
    (x) => x.round === 1 && x.phase === "REVEAL",
    150_000,
    "round 1 never revealed",
  );
  const t = guessTimings(watcher.frames, 1);
  const problems = Object.entries(t.botLockShareOfWindow)
    .filter(([, s]) => s < SLOW_MIN - SLOW_SLACK || s > SLOW_MAX + SLOW_SLACK)
    .map(([name, s]) => `${name} locked at ${s} of the window`);
  // T8: a spectator never gets the roles card.
  const rolesCards = await watcher.page
    .getByRole("dialog", { name: "Partner or Shark?" })
    .count();
  save(`${PREFIX}-watch.json`, {
    build: build(),
    rounds: [t],
    rolesCardsOpenAtReveal: rolesCards,
    problems,
  });
  await watcher.context.close();
  expect(problems, "watch-mode pacing").toEqual([]);
  expect(rolesCards, "no roles card in watch mode").toBe(0);
});
