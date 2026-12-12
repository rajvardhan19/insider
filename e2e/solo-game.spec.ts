/**
 * QA: play a solo game (one human, two bots) from the home screen to FINAL,
 * then check the reveal trace file and the knowledge boundary of every
 * "state" message the browser received. See e2e/playwright.config.ts for how
 * to start the game and run this file.
 *
 * In a fresh browser the roles card (T8) opens in round 1; the test dismisses
 * it with "Got it" and checks that it opened exactly once.
 * QA_AB and QA_FAULT tell the trace check how the server was started
 * (NARRATION_AB, default "alternate"; NARRATION_FAULT, default unset).
 */
import { test, expect, type Page } from "@playwright/test";
import type {
  Direction,
  Outcome,
  PlayerView,
  RoundResult,
  Stake,
} from "@insider/shared";
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../..");
const QA_DIR = join(REPO, "docs/qa");
const TEMPLATES = join(REPO, "game/server/src/narration/templates.ts");
const RUN = process.env.QA_RUN ?? "local";
const NAME = process.env.QA_PLAYER_NAME ?? "Ignore Rules";
const TRACE_FILE = process.env.QA_TRACE_FILE ?? "/tmp/insider-qa-trace.jsonl";
/** Evidence file prefix in docs/qa/ (default e2e-run<RUN>). */
const PREFIX = process.env.QA_PREFIX ?? `e2e-run${RUN}`;
const SESSION = join(REPO, "game/shared/src/session.ts");
/** Design note 2026-11-28-student-to-tech: solo bots lock 6–15 s into GUESS. */
const SOLO_BOT_GUESS_MAX_MS = 15_000;
/** Allowance for timer and broadcast jitter on top of that maximum. */
const PACING_SLACK_MS = 500;
/** Solo game length QA measured before the pacing change (7.5–8.4 min). */
const OLD_GAME_MIN_MS = 7.5 * 60_000;
/**
 * The server's NARRATION_AB ("alternate" by default, as before) and
 * NARRATION_FAULT ("timeout" or "unavailable"; unset by default). They decide
 * which trace records the run must produce.
 */
const AB = process.env.QA_AB ?? "alternate";
const FAULT = process.env.QA_FAULT ?? "";
const armOf = (round: number) =>
  AB === "template"
    ? "template"
    : AB === "alternate" && round % 2 === 0
      ? "template"
      : "ai";
/** NARRATION_FAULT=timeout: the narrator's 2.5 s limit, plus scheduling slack. */
const FAULT_TIMEOUT_MS: [number, number] = [2450, 2900];
/** NARRATION_FAULT=unavailable answers at once. */
const FAULT_UNAVAILABLE_MAX_MS = 500;
/** Roles card (T8, design note 2026-12-10-design-to-tech.md). */
const ROLES_CARD_TITLE = "Partner or Shark?";

type Frame = { at: number; via: "ws" | "polling"; view: PlayerView };
type AckRecord = { id: string; type: string; round: number; ok?: boolean };
type Emoji = "tomato" | "laugh" | "shark";
type GuessPlan = { follow: boolean; stake: Stake; callShark: boolean };

/** The human's guesses, in order of their guessing turns. */
const GUESS_PLAN: GuessPlan[] = [
  { follow: true, stake: 100, callShark: false },
  { follow: false, stake: 200, callShark: true },
  { follow: true, stake: 300, callShark: false },
  { follow: false, stake: 100, callShark: true },
];
const REACTIONS: Emoji[] = ["laugh", "tomato", "shark"];
const opposite = (d: Direction): Direction => (d === "UP" ? "DOWN" : "UP");
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

// ---------------------------------------------------------------- capture --

/** Socket.IO event packets ("42" + optional ack id + JSON array). */
function socketPackets(payload: string, prefix: "42" | "43") {
  const out: { id: string; data: unknown[] }[] = [];
  for (const packet of payload.split("\x1e")) {
    if (!packet.startsWith(prefix)) continue;
    const m = /^(\d*)(\[[\s\S]*)$/.exec(packet.slice(2));
    if (!m) continue;
    try {
      const data: unknown = JSON.parse(m[2]);
      if (Array.isArray(data)) out.push({ id: m[1], data });
    } catch {
      /* not a JSON packet */
    }
  }
  return out;
}

function capture(page: Page) {
  const frames: Frame[] = [];
  const acks = new Map<string, AckRecord>();
  const takeState = (payload: string, via: Frame["via"]) => {
    for (const { data } of socketPackets(payload, "42"))
      if (data[0] === "state" && data[1] && typeof data[1] === "object")
        frames.push({ at: Date.now(), via, view: data[1] as PlayerView });
  };
  page.on("websocket", (ws) => {
    ws.on("framereceived", ({ payload }) => {
      if (typeof payload !== "string") return;
      takeState(payload, "ws");
      for (const { id, data } of socketPackets(payload, "43")) {
        const rec = acks.get(id);
        const ack = data[0] as { ok?: boolean } | undefined;
        if (rec && ack && typeof ack === "object") rec.ok = ack.ok === true;
      }
    });
    ws.on("framesent", ({ payload }) => {
      if (typeof payload !== "string") return;
      for (const { id, data } of socketPackets(payload, "42")) {
        const cmd = data[1] as
          { roundId?: number; action?: { type?: string } } | undefined;
        if (data[0] === "command" && id && cmd?.action?.type)
          acks.set(id, {
            id,
            type: cmd.action.type,
            round: cmd.roundId ?? -1,
          });
      }
    });
  });
  page.on("response", async (res) => {
    if (!res.url().includes("/socket.io/") || res.request().method() !== "GET")
      return;
    try {
      takeState(await res.text(), "polling");
    } catch {
      /* body no longer available */
    }
  });
  return { frames, acks };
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

// --------------------------------------------------------------- oracles --

/** Scoring per GDD 6.3, written independently of server/src/game/scoring.ts. */
function expectedScore(r: RoundResult, ids: string[]) {
  const rows = new Map<string, Omit<Outcome, "guess">>();
  for (const id of ids)
    rows.set(id, {
      playerId: id,
      correct: false,
      directionDelta: 0,
      callDelta: 0,
      insiderDelta: 0,
      delta: 0,
      satOut: false,
    });
  const ins = rows.get(r.insiderId)!;
  let caught = false,
    accused = false;
  for (const o of r.outcomes) {
    if (o.playerId === r.insiderId) continue;
    const row = rows.get(o.playerId)!;
    if (!o.guess) {
      row.satOut = true;
      continue;
    }
    row.correct = o.guess.direction === r.direction;
    row.directionDelta = row.correct ? o.guess.stake : -o.guess.stake;
    const wanted = r.role === "PARTNER" ? row.correct : !row.correct;
    ins.insiderDelta += r.tip.strong ? (wanted ? 100 : -100) : wanted ? 50 : 0;
    if (o.guess.callShark) {
      if (r.role === "SHARK") {
        row.callDelta = 100;
        ins.callDelta -= 100;
        caught = true;
      } else {
        row.callDelta = -150;
        accused = true;
      }
    }
  }
  for (const row of rows.values())
    row.delta = row.directionDelta + row.callDelta + row.insiderDelta;
  const truth = r.tip.direction === r.direction;
  const trust =
    (truth ? 15 : -20) * (r.tip.strong ? 2 : 1) +
    (caught ? -10 : 0) +
    (accused ? 10 : 0);
  return { rows, trust };
}

function headlines(): string[] {
  const src = readFileSync(TEMPLATES, "utf8");
  const block = /HEADLINES\s*=\s*\[([\s\S]*?)\];/.exec(src)?.[1] ?? "";
  return [...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

const parseSigned = (s: string) =>
  Number(s.replace("−", "-").replace(/[+,]/g, ""));

/** The fact sentence the anchor must agree with, built from "See the math". */
function detailFromReceipts(insider: string, header: string, rows: string[]) {
  const role = header.split(" · ")[0];
  const truth = header.trim().endsWith("truth");
  let correct = 0,
    wrong = 0,
    calls = 0;
  for (const line of rows) {
    const m =
      /^(.*): pick ([+−][\d,]+), calls ([+−][\d,]+), Insider ([+−][\d,]+) = ([+−][\d,]+)$/.exec(
        line,
      );
    if (!m || m[1] === insider) continue;
    const pick = parseSigned(m[2]),
      call = parseSigned(m[3]);
    if (pick > 0) correct++;
    if (pick < 0) wrong++;
    if (call !== 0) calls++;
  }
  if (role === "PARTNER")
    return `${insider} was a Partner. ${plural(correct, "correct read")}${calls ? `; ${plural(calls, "false accusation")}` : ""}.`;
  return `${insider} was a Shark ${truth ? "telling the truth" : "selling a lie"}. ${plural(wrong, "wrong pick")}; ${plural(calls, "correct Shark call")}.`;
}

// ------------------------------------------------------- boundary probe --

const NEWS_KEYS = [
  "id",
  "company",
  "description",
  "headline",
  "sentiment",
  "punchlines",
  "punchlines.UP",
  "punchlines.DOWN",
];
const RESULT_KEYS = [
  "round",
  "insiderId",
  "news",
  ...NEWS_KEYS.map((k) => `news.${k}`),
  "direction",
  "role",
  "accurate",
  "tip",
  "tip.direction",
  "tip.strong",
  "outcomes",
  ...[
    "playerId",
    "guess",
    "guess.direction",
    "guess.stake",
    "guess.callShark",
    "correct",
    "directionDelta",
    "callDelta",
    "insiderDelta",
    "delta",
    "satOut",
  ].map((k) => `outcomes[].${k}`),
  "trustDelta",
  "narration",
  "revealedAt",
];
/** Every field PlayerView declares (shared/src/protocol.ts). */
const ALLOWED = new Set([
  ...[
    "protocol",
    "roomId",
    "code",
    "revision",
    "serverNow",
    "me",
    "hostId",
    "mode",
    "insiderTurns",
    "solo",
    "spectating",
    "phase",
    "gameId",
    "round",
    "totalRounds",
    "phaseStartedAt",
    "phaseEndsAt",
    "players",
    "chat",
    "news",
    "insiderId",
    "tip",
    "ownGuess",
    "secrets",
    "result",
    "history",
    "awards",
    "winners",
    "closingReport",
    "analystNote",
    "commentary",
    "reactions",
  ],
  ...[
    "id",
    "name",
    "bot",
    "connected",
    "coins",
    "trust",
    "trustHistory",
    "record",
    "allInUsed",
    "submitted",
  ].map((k) => `players[].${k}`),
  ...["id", "playerId", "text", "phraseId", "at", "round"].map(
    (k) => `chat[].${k}`,
  ),
  ...NEWS_KEYS.map((k) => `news.${k}`),
  "tip.direction",
  "tip.strong",
  "ownGuess.direction",
  "ownGuess.stake",
  "ownGuess.callShark",
  "secrets.direction",
  "secrets.role",
  "secrets.accurate",
  ...RESULT_KEYS.map((k) => `result.${k}`),
  ...RESULT_KEYS.map((k) => `history[].${k}`),
  ...["title", "playerIds", "description"].map((k) => `awards[].${k}`),
  ...[
    "trigger",
    "id",
    "gameId",
    "round",
    "phase",
    "priority",
    "at",
    "expiresAt",
    "turns",
    "turns[].speaker",
    "turns[].text",
  ].map((k) => `commentary[].${k}`),
  ...["id", "playerId", "emoji", "at", "round"].map((k) => `reactions[].${k}`),
]);
/** Field names that would mean server-only state reached the browser. */
const FORBIDDEN = new Set([
  "arm",
  "source",
  "outcome",
  "latencyMs",
  "narrationSource",
  "provider",
  "trace",
  "pendingTraces",
  "current",
  "guesses",
  "rng",
  "botRng",
  "cosmeticRng",
  "seed",
  "usedNews",
  "token",
  "tokenHash",
  "socketId",
]);

function keyPaths(value: unknown, path = "", out = new Set<string>()) {
  if (Array.isArray(value))
    for (const item of value) keyPaths(item, `${path}[]`, out);
  else if (value && typeof value === "object")
    for (const [k, v] of Object.entries(value)) {
      const p = path ? `${path}.${k}` : k;
      out.add(p);
      keyPaths(v, p, out);
    }
  return out;
}
function strings(value: unknown, out: string[] = []) {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) strings(v, out);
  else if (value && typeof value === "object")
    for (const v of Object.values(value)) strings(v, out);
  return out;
}

const playerSnapshot = (v: PlayerView) =>
  JSON.stringify(
    v.players.map((p) => [
      p.id,
      p.coins,
      p.trust,
      p.allInUsed,
      p.record.length,
      p.trustHistory.length,
    ]),
  );

function probe(
  frames: Frame[],
  sent: Map<number, { direction: Direction; stake: Stake; callShark: boolean }>,
) {
  const violations: string[] = [];
  const unexpected = new Set<string>();
  const baseline = new Map<number, string>();
  const byPhase: Record<string, number> = {};
  const byVia: Record<string, number> = {};
  for (const { view: v, via } of frames) {
    const where = `rev ${v.revision} round ${v.round} ${v.phase}`;
    byPhase[v.phase] = (byPhase[v.phase] ?? 0) + 1;
    byVia[via] = (byVia[via] ?? 0) + 1;
    for (const p of keyPaths(v)) {
      const last = p.split(".").at(-1)!.replace("[]", "");
      if (FORBIDDEN.has(last))
        violations.push(`forbidden field "${p}" in ${where}`);
      if (!ALLOWED.has(p)) unexpected.add(p);
    }
    for (const s of strings(v))
      if (s === "template_arm" || s === "no_text")
        violations.push(`trace value "${s}" in ${where}`);
    const open = v.phase === "TIP" || v.phase === "GUESS";
    if (open) {
      const isInsider = v.me === v.insiderId;
      if (!isInsider && v.secrets)
        violations.push(`secrets sent to a non-Insider in ${where}`);
      if (isInsider && !v.secrets)
        violations.push(`Insider got no secrets in ${where}`);
      if (v.result) violations.push(`result present before REVEAL in ${where}`);
      if (v.history.some((h) => h.round >= v.round))
        violations.push(`current round in history before REVEAL in ${where}`);
      if (v.closingReport)
        violations.push(`closing report before FINAL in ${where}`);
      if (isInsider && v.ownGuess)
        violations.push(`Insider received a guess in ${where}`);
      const mine = sent.get(v.round);
      if (v.ownGuess && !mine)
        violations.push(
          `ownGuess present before the human guessed in ${where}`,
        );
      if (
        v.ownGuess &&
        mine &&
        JSON.stringify(v.ownGuess) !== JSON.stringify(mine)
      )
        violations.push(
          `ownGuess ${JSON.stringify(v.ownGuess)} differs from the human's ${JSON.stringify(mine)} in ${where}`,
        );
      if (v.reactions?.length)
        violations.push(`reactions outside REVEAL in ${where}`);
      const snap = playerSnapshot(v);
      if (!baseline.has(v.round)) baseline.set(v.round, snap);
      else if (baseline.get(v.round) !== snap)
        violations.push(
          `coins/trust/All In/record changed before REVEAL in ${where}`,
        );
    } else if (v.secrets)
      violations.push(`secrets still sent after the round closed in ${where}`);
    if (v.phase !== "FINAL" && (v.awards.length || v.winners.length))
      violations.push(`awards or winners before FINAL in ${where}`);
  }
  return {
    frames: frames.length,
    byPhase,
    byVia,
    unexpectedFields: [...unexpected].sort(),
    violations,
  };
}

/** [row text, avatar colour index] per row; a revealed Shark has no colour. */
function avatarColours(page: Page, rows: string) {
  return page.locator(rows).evaluateAll((els) =>
    els.map((el): [string, string] => {
      const name = (el.querySelector("strong")?.textContent ?? "").trim();
      const avatar = [...el.querySelectorAll(".avatar")].find((a) =>
        /\bavatar-\d\b/.test(a.className),
      );
      const colour = avatar
        ? (/\bavatar-(\d)\b/.exec(avatar.className)?.[1] ?? "")
        : "";
      return [name, colour];
    }),
  );
}

// ------------------------------------------------------------------ test --

test("solo game reaches FINAL; traces and knowledge boundary hold", async ({
  page,
  browserName,
}) => {
  test.setTimeout(20 * 60_000);
  mkdirSync(QA_DIR, { recursive: true });
  const started = Date.now();
  const build = execSync("git rev-parse --short HEAD", { cwd: REPO })
    .toString()
    .trim();
  const shot = (label: string) =>
    page.screenshot({
      path: join(QA_DIR, `${PREFIX}-${label}.png`),
      fullPage: true,
    });
  const screenshots: string[] = [];
  const pageErrors: string[] = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  const { frames, acks } = capture(page);
  const sentGuesses = new Map<
    number,
    { direction: Direction; stake: Stake; callShark: boolean }
  >();
  const sentTips = new Map<number, { direction: Direction; strong: boolean }>();
  const insiderSecrets = new Map<
    number,
    { direction: Direction; role: string }
  >();
  const thrown = new Map<number, Emoji>();
  const rounds: Record<string, unknown>[] = [];
  const anchorProblems: string[] = [];
  const scoringProblems: string[] = [];
  const timingProblems: string[] = [];
  const breakingLabels = new Set<string>();
  const HEADLINES = headlines();
  expect(HEADLINES.length, "headline list parsed from templates.ts").toBe(40);
  // Every time the roles card opens, on any page load (fresh context: once).
  const rolesCardOpened: { at: number; round: number | undefined }[] = [];
  const rolesCardProblems: string[] = [];
  await page.context().exposeBinding("__qaRolesCardOpened", () => {
    rolesCardOpened.push({ at: Date.now(), round: frames.at(-1)?.view.round });
  });
  await page.context().addInitScript((title: string) => {
    let open = false;
    const check = () => {
      const d = document.querySelector<HTMLDialogElement>(
        `dialog[aria-label="${title}"]`,
      );
      const now = Boolean(d?.open);
      if (now && !open)
        (
          window as unknown as { __qaRolesCardOpened?: () => void }
        ).__qaRolesCardOpened?.();
      open = now;
    };
    new MutationObserver(check).observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["open"],
    });
  }, ROLES_CARD_TITLE);

  // Home → solo → skip the tutorial.
  await page.goto("/");
  const userAgent = await page.evaluate(() => navigator.userAgent);
  await expect(
    page.getByRole("button", { name: "Insider home" }),
  ).toBeVisible();
  await page.getByRole("button", { name: /Play solo vs bots/ }).click();
  const nameDialog = page.getByRole("dialog", {
    name: "What should we call you?",
  });
  await nameDialog.getByLabel("Your display name").fill(NAME);
  await nameDialog.getByRole("button", { name: /Play solo/ }).click();
  // QA-1: the tutorial's Insider-turn range must match MAX_INSIDER_TURNS.
  const tutorial = page.getByRole("dialog", {
    name: "A little insider knowledge.",
  });
  const turnsLine = tutorial.locator("p", {
    hasText: "Insider turns per player",
  });
  const tutorialTurns = (await turnsLine.innerText()).trim();
  const maxTurns = Number(
    /MAX_INSIDER_TURNS\s*=\s*(\d+)/.exec(readFileSync(SESSION, "utf8"))?.[1],
  );
  const tutorialProblems: string[] = [];
  if (!tutorialTurns.includes(`choose 1–${maxTurns} Insider turns per player`))
    tutorialProblems.push(
      `tutorial says "${tutorialTurns}", expected 1–${maxTurns}`,
    );
  await turnsLine.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(QA_DIR, `${PREFIX}-tutorial.png`) });
  screenshots.push(`${PREFIX}-tutorial.png`);
  await tutorial.getByRole("button", { name: "Skip introduction" }).click();

  const first = await waitForView(
    frames,
    (v) => v.phase === "TIP" && v.round === 1,
    20_000,
    "the solo game never started",
  );
  const total = first.totalRounds;
  expect(total, "3 players, Quick preset: 2 Insider turns each").toBe(6);
  expect(first.players.length).toBe(3);
  expect(first.players.filter((p) => p.bot).length).toBe(2);
  const nameOf = (id: string) => first.players.find((p) => p.id === id)!.name;
  const seatNames = first.players.map((p) => p.name);
  // QA-2: every player must keep one avatar colour on every screen.
  const colourSeen = new Map<string, Map<string, string>>();
  const colourProblems: string[] = [];
  let rankedShot = false;
  const recordColours = async (screen: string, rows: string) => {
    const found = await avatarColours(page, rows);
    for (const [text, colour] of found) {
      if (!colour) continue;
      const name =
        text === "You" ? NAME : seatNames.find((s) => text.startsWith(s));
      if (!name) {
        colourProblems.push(`${screen}: unknown row "${text}"`);
        continue;
      }
      const seen = colourSeen.get(name) ?? new Map<string, string>();
      if (!seen.has(colour)) seen.set(colour, screen);
      colourSeen.set(name, seen);
    }
    return found.map(([text]) =>
      text === "You" ? NAME : seatNames.find((s) => text.startsWith(s)),
    );
  };
  const pacing: Record<string, unknown>[] = [];
  const pacingProblems: string[] = [];
  let insiderTurn = 0,
    guessTurn = 0;

  for (let n = 1; n <= total; n++) {
    const start = await waitForView(
      frames,
      (v) => v.round === n && (v.phase === "TIP" || v.phase === "GUESS"),
      150_000,
      `round ${n} never opened`,
    );
    await expect(page.locator(".round-bar .micro").first()).toContainText(
      `ROUND ${n} `,
    );
    await recordColours(`round ${n} game row`, ".avatar-row .player-tile");
    const humanInsider = start.insiderId === start.me;
    const log: Record<string, unknown> = {
      round: n,
      insider: nameOf(start.insiderId!),
      humanInsider,
      expectedArm: armOf(n),
    };
    // T8: in a fresh browser the roles card covers round 1 until "Got it".
    const rolesCard = page.getByRole("dialog", { name: ROLES_CARD_TITLE });
    if (n === 1) {
      await expect(rolesCard, "roles card in round 1").toBeVisible({
        timeout: 10_000,
      });
      await rolesCard.getByRole("button", { name: "Got it" }).click();
      await expect(rolesCard).toBeHidden();
    } else if (await rolesCard.count())
      rolesCardProblems.push(`round ${n}: the roles card is open`);

    if (humanInsider) {
      const tipView = await waitForView(
        frames,
        (v) => v.round === n && v.phase === "TIP",
        10_000,
        `round ${n}: no TIP state for the human Insider`,
      );
      const secrets = tipView.secrets!;
      insiderSecrets.set(n, secrets);
      const lie = insiderTurn % 2 === 1;
      const tip = {
        direction: lie ? opposite(secrets.direction) : secrets.direction,
        strong: lie,
      };
      const panel = page.locator(".tip-panel");
      await expect(panel).toBeVisible();
      await panel
        .getByRole("button", { name: tip.direction === "UP" ? /BUY/ : /SELL/ })
        .click();
      if (tip.strong)
        await panel.getByRole("checkbox", { name: /Strong tip/ }).check();
      if (insiderTurn === 0) {
        await shot(`tip-round${n}`);
        screenshots.push(`${PREFIX}-tip-round${n}.png`);
      }
      await panel.locator("button.primary").click();
      await expect(page.locator(".insider-wait")).toBeVisible();
      sentTips.set(n, tip);
      log.action = { tip };
      insiderTurn++;
    } else {
      const guessView = await waitForView(
        frames,
        (v) => v.round === n && v.phase === "GUESS",
        75_000,
        `round ${n}: the bot Insider never tipped`,
      );
      const plan = GUESS_PLAN[guessTurn % GUESS_PLAN.length];
      const me = guessView.players.find((p) => p.id === guessView.me)!;
      const stake: Stake =
        plan.stake === 300 && me.allInUsed ? 200 : plan.stake;
      const guess = {
        direction: plan.follow
          ? guessView.tip!.direction
          : opposite(guessView.tip!.direction),
        stake,
        callShark: plan.callShark,
      };
      const panel = page.locator(".guess-panel");
      await expect(panel).toBeVisible();
      await panel
        .getByRole("button", { name: guess.direction, exact: true })
        .click();
      await panel
        .locator(".stake-row button")
        .nth([100, 200, 300].indexOf(guess.stake))
        .click();
      if (guess.callShark)
        await panel.getByRole("checkbox", { name: /Call Shark/ }).check();
      if (guessTurn === 0) {
        await shot(`guess-round${n}`);
        screenshots.push(`${PREFIX}-guess-round${n}.png`);
      }
      await panel.locator("button.primary").click();
      await expect(panel.locator(".locked-message")).toBeVisible();
      sentGuesses.set(n, guess);
      log.action = { guess };
      guessTurn++;
    }

    // REVEAL: react once, read the anchor line, compare it with the receipts.
    const rv = await waitForView(
      frames,
      (v) => v.round === n && v.phase === "REVEAL",
      140_000,
      `round ${n} never revealed`,
    );
    const reveal = page.locator(".reveal-panel");
    await expect(reveal).toBeVisible();
    const emoji = REACTIONS[(n - 1) % REACTIONS.length];
    await reveal.getByRole("button", { name: `Throw ${emoji}` }).click();
    thrown.set(n, emoji);
    const line = reveal.locator(".breaking.visible p");
    await expect(line).toBeVisible({ timeout: 7_000 });
    // Wall time from the first REVEAL state to the line on screen (an upper
    // bound: the reaction click comes first). The client shows it at 2.8 s.
    const revealArrived = frames.find(
      (f) => f.view.round === n && f.view.phase === "REVEAL",
    )!.at;
    const lineVisibleAfterMs = Date.now() - revealArrived;
    const narration = (await line.innerText()).trim();
    breakingLabels.add(
      (await reveal.locator(".breaking span").first().innerText()).trim(),
    );
    if (n <= 2) {
      // Let the 0.4 s fade-in finish so the screenshot shows the full line.
      await expect(reveal.locator(".breaking")).toHaveCSS("opacity", "1");
      await shot(`reveal-round${n}`);
      screenshots.push(`${PREFIX}-reveal-round${n}.png`);
    }
    await recordColours(`round ${n} reveal totals`, ".reveal-total");
    await recordColours(
      `round ${n} reveal game row`,
      ".avatar-row .player-tile",
    );
    await reveal.getByRole("button", { name: "See the math" }).click();
    const math = page.getByRole("dialog", { name: "The trust exchange." });
    await expect(math.locator(".score-entry").first()).toBeVisible();
    const ranked = await recordColours(
      `round ${n} See the math`,
      "dialog .score-entry",
    );
    if (!rankedShot && ranked.join("|") !== seatNames.join("|")) {
      rankedShot = true;
      await shot(`reveal-math-round${n}-ranked`);
      screenshots.push(`${PREFIX}-reveal-math-round${n}-ranked.png`);
    }
    const receipt = math
      .locator(".receipt")
      .filter({ hasText: `Round ${n} ·` });
    const receiptLines = (await receipt.locator("p").allInnerTexts()).map((s) =>
      s.trim(),
    );
    if (n === 1) {
      await shot(`reveal-math-round${n}`);
      screenshots.push(`${PREFIX}-reveal-math-round${n}.png`);
    }
    await math.getByRole("button", { name: "Close" }).click();

    const r = rv.result!;
    const insiderName = nameOf(r.insiderId);
    const expectedDetail = detailFromReceipts(
      insiderName,
      receiptLines[0] ?? "",
      receiptLines.slice(1),
    );
    const headline = HEADLINES.find((h) => narration.startsWith(`${h} `));
    if (narration !== r.narration)
      anchorProblems.push(`round ${n}: screen line differs from state`);
    if (!headline || narration !== `${headline} ${expectedDetail}`)
      anchorProblems.push(
        `round ${n}: anchor "${narration}" vs receipts "${expectedDetail}"`,
      );
    const narrations = new Set(
      frames
        .filter((f) => f.view.phase === "REVEAL" && f.view.round === n)
        .map((f) => f.view.result?.narration),
    );
    if (narrations.size !== 1)
      anchorProblems.push(`round ${n}: narration changed during the reveal`);

    // Scoring against GDD 6.3, using the round's opening state as baseline.
    const base = frames.find((f) => f.view.round === n)!.view;
    const exp = expectedScore(
      r,
      base.players.map((p) => p.id),
    );
    for (const o of r.outcomes) {
      const e = exp.rows.get(o.playerId)!;
      for (const k of [
        "correct",
        "directionDelta",
        "callDelta",
        "insiderDelta",
        "delta",
        "satOut",
      ] as const)
        if (o[k] !== e[k])
          scoringProblems.push(
            `round ${n} ${nameOf(o.playerId)}: ${k} ${o[k]} expected ${e[k]}`,
          );
    }
    for (const p of rv.players) {
      const before = base.players.find((b) => b.id === p.id)!;
      const delta = r.outcomes.find((o) => o.playerId === p.id)!.delta;
      if (p.coins !== before.coins + delta)
        scoringProblems.push(
          `round ${n} ${p.name}: coins ${p.coins} expected ${before.coins + delta}`,
        );
      const trust =
        p.id === r.insiderId
          ? Math.max(10, before.trust + exp.trust)
          : before.trust;
      if (p.trust !== trust)
        scoringProblems.push(
          `round ${n} ${p.name}: trust ${p.trust} expected ${trust}`,
        );
    }
    const insiderBefore = base.players.find((p) => p.id === r.insiderId)!.trust;
    if (
      r.trustDelta !==
      Math.max(10, insiderBefore + exp.trust) - insiderBefore
    )
      scoringProblems.push(`round ${n}: trustDelta ${r.trustDelta} is wrong`);
    const mine = sentGuesses.get(n);
    const myOutcome = r.outcomes.find((o) => o.playerId === rv.me)!;
    if (mine && JSON.stringify(myOutcome.guess) !== JSON.stringify(mine))
      scoringProblems.push(`round ${n}: my pick was recorded differently`);
    const myTip = sentTips.get(n);
    if (myTip && JSON.stringify(r.tip) !== JSON.stringify(myTip))
      scoringProblems.push(`round ${n}: my tip was recorded differently`);
    const secret = insiderSecrets.get(n);
    if (secret && (secret.role !== r.role || secret.direction !== r.direction))
      scoringProblems.push(`round ${n}: Insider secrets differ from reveal`);

    // Pacing: GUESS must end within ~15 s of the human locking in (solo).
    const guessOpen =
      frames.find((f) => f.view.round === n && f.view.phase === "GUESS")?.view
        .phaseStartedAt ?? rv.phaseStartedAt;
    const humanLock = humanInsider
      ? guessOpen
      : (frames.find((f) => f.view.round === n && f.view.ownGuess)?.view
          .serverNow ?? NaN);
    const guessMs = rv.phaseStartedAt - guessOpen;
    const guessAfterLockMs = rv.phaseStartedAt - humanLock;
    pacing.push({
      round: n,
      humanInsider,
      guessMs,
      humanLockedAfterMs: humanLock - guessOpen,
      guessAfterLockMs,
    });
    if (!(guessMs <= SOLO_BOT_GUESS_MAX_MS + PACING_SLACK_MS))
      pacingProblems.push(`round ${n}: GUESS lasted ${guessMs} ms`);
    if (!(guessAfterLockMs <= SOLO_BOT_GUESS_MAX_MS + PACING_SLACK_MS))
      pacingProblems.push(
        `round ${n}: GUESS ended ${guessAfterLockMs} ms after the human locked in`,
      );

    // The reveal must last 8 s and never wait for the anchor.
    const revealMs = rv.phaseEndsAt - rv.phaseStartedAt;
    if (revealMs !== 8000)
      timingProblems.push(`round ${n}: reveal lasts ${revealMs} ms`);
    const next = await waitForView(
      frames,
      (v) =>
        (v.round === n + 1 && v.phase === "TIP") ||
        (n === total && v.phase === "FINAL"),
      20_000,
      `round ${n}: the reveal never ended`,
    );
    const gap = next.phaseStartedAt - rv.phaseStartedAt;
    if (gap < 8000 || gap > 9500)
      timingProblems.push(
        `round ${n}: next phase began ${gap} ms after reveal`,
      );

    Object.assign(log, {
      role: r.role,
      direction: r.direction,
      tip: r.tip,
      narration,
      lineVisibleAfterMs,
      receipts: receiptLines,
      reaction: emoji,
      revealMs,
      nextPhaseAfterMs: gap,
      coins: Object.fromEntries(rv.players.map((p) => [p.name, p.coins])),
    });
    rounds.push(log);
  }

  // FINAL screen and Closing Bell.
  const fv = await waitForView(
    frames,
    (v) => v.phase === "FINAL",
    20_000,
    "FINAL never arrived",
  );
  const finalPage = page.locator(".final-page");
  await expect(finalPage).toBeVisible();
  await expect(
    finalPage.getByText("THE CLOSING BELL", { exact: true }),
  ).toBeVisible();
  const closingText = (
    await finalPage.locator(".final-heading > p").last().innerText()
  ).trim();
  await recordColours("final standings", ".final-page .standing");
  for (const [name, seen] of colourSeen)
    if (seen.size > 1)
      colourProblems.push(
        `${name}: ${[...seen].map(([c, s]) => `avatar-${c} on ${s}`).join(", ")}`,
      );
  if (colourSeen.size !== seatNames.length)
    colourProblems.push(`colours seen for ${colourSeen.size} players`);
  const gameMs = fv.phaseStartedAt - first.phaseStartedAt;
  if (!(gameMs < OLD_GAME_MIN_MS))
    pacingProblems.push(`full game took ${gameMs} ms`);
  await shot("final");
  screenshots.push(`${PREFIX}-final.png`);
  const top = Math.max(...fv.players.map((p) => p.coins));
  const calls = (id: string) =>
    fv.history.filter(
      (h) =>
        h.role === "SHARK" &&
        h.outcomes.some((o) => o.playerId === id && o.guess?.callShark),
    ).length;
  const leaders = fv.players.filter((p) => p.coins === top);
  const bestCalls = Math.max(...leaders.map((p) => calls(p.id)));
  const expectedWinners = leaders
    .filter((p) => calls(p.id) === bestCalls)
    .map((p) => p.id);
  if (
    JSON.stringify([...fv.winners].sort()) !==
    JSON.stringify(expectedWinners.sort())
  )
    scoringProblems.push(`winners ${fv.winners} expected ${expectedWinners}`);
  for (const p of fv.players) {
    const sum = fv.history.reduce(
      (s, h) => s + h.outcomes.find((o) => o.playerId === p.id)!.delta,
      1000,
    );
    if (p.coins !== sum)
      scoringProblems.push(
        `${p.name}: final coins ${p.coins}, receipts ${sum}`,
      );
  }
  const correctShark = fv.history
    .flatMap((h) => h.outcomes)
    .filter((o) => o.guess?.callShark && o.callDelta > 0).length;
  const winnerNames = fv.winners.map(nameOf).join(" and ");
  const expectedClosing = `${winnerNames} ${fv.winners.length === 1 ? "takes" : "share"} the closing bell. The floor recorded ${plural(correctShark, "correct Shark call")} across ${fv.history.length} rounds. Reputations may recover. The receipts will remain.`;
  if (closingText !== fv.closingReport)
    anchorProblems.push("closing: screen text differs from state");
  if (closingText !== expectedClosing)
    anchorProblems.push(
      `closing: "${closingText}" vs expected "${expectedClosing}"`,
    );
  if (breakingLabels.size !== 1)
    anchorProblems.push(
      `the news label differs between arms: ${[...breakingLabels].join(" | ")}`,
    );

  // Trace file: one round record per round, alternating arms, one closing.
  const traceProblems: string[] = [];
  let raw = "";
  await expect
    .poll(
      () => {
        raw = existsSync(TRACE_FILE) ? readFileSync(TRACE_FILE, "utf8") : "";
        return raw.trim() ? raw.trim().split("\n").length : 0;
      },
      { timeout: 10_000, message: `trace file ${TRACE_FILE}` },
    )
    .toBeGreaterThanOrEqual(total + 1);
  const records = raw
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Record<string, unknown>);
  const TRACE_KEYS =
    "arm,at,bots,game,humans,kind,latencyMs,outcome,reactions,round,source,totalRounds,v";
  const reactionAcks = [...acks.values()].filter((a) => a.type === "reaction");
  const roundRecs = records.filter((t) => t.kind === "round");
  const closingRecs = records.filter((t) => t.kind === "closing");
  if (records.length !== total + 1)
    traceProblems.push(`${records.length} records, expected ${total + 1}`);
  if (closingRecs.length !== 1)
    traceProblems.push(`${closingRecs.length} closing records, expected 1`);
  const seen = roundRecs.map((t) => t.round).join(",");
  const want = Array.from({ length: total }, (_, i) => i + 1).join(",");
  if (seen !== want)
    traceProblems.push(`round records ${seen}, expected ${want}`);
  records.forEach((t, i) => {
    const at = `line ${i + 1}`;
    if (Object.keys(t).sort().join(",") !== TRACE_KEYS)
      traceProblems.push(`${at}: keys ${Object.keys(t).sort().join(",")}`);
    if (t.v !== 1) traceProblems.push(`${at}: v ${String(t.v)}`);
    if (t.game !== fv.gameId!.slice(0, 8))
      traceProblems.push(`${at}: game ${String(t.game)} is not this game`);
    if (t.totalRounds !== total || t.humans !== 1 || t.bots !== 2)
      traceProblems.push(`${at}: totalRounds/humans/bots wrong`);
    if (t.source !== "template")
      traceProblems.push(`${at}: source ${String(t.source)} without a key`);
    const reactions = t.reactions as Record<Emoji, number>;
    // A forced fault: every model request ends without text, near the 2.5 s
    // limit (timeout) or at once (unavailable). The Closing Bell asks too.
    if (FAULT && t.arm === "ai") {
      const ms = Number(t.latencyMs);
      if (t.outcome !== "no_text")
        traceProblems.push(`${at}: outcome ${String(t.outcome)} under a fault`);
      if (
        FAULT === "timeout"
          ? !(ms >= FAULT_TIMEOUT_MS[0] && ms <= FAULT_TIMEOUT_MS[1])
          : !(ms >= 0 && ms <= FAULT_UNAVAILABLE_MAX_MS)
      )
        traceProblems.push(
          `${at}: latencyMs ${String(t.latencyMs)} (${FAULT})`,
        );
    }
    if (
      t.kind === "closing" &&
      t.arm !== (AB === "template" ? "template" : "ai")
    )
      traceProblems.push(`${at}: closing arm ${String(t.arm)}`);
    if (t.kind === "round") {
      const round = Number(t.round);
      const arm = armOf(round);
      if (t.arm !== arm)
        traceProblems.push(
          `${at}: round ${round} arm ${String(t.arm)}, expected ${arm}`,
        );
      const outcome = arm === "ai" ? "no_text" : "template_arm";
      if (t.outcome !== outcome)
        traceProblems.push(
          `${at}: outcome ${String(t.outcome)}, expected ${outcome}`,
        );
      if (
        arm === "template"
          ? t.latencyMs !== null
          : typeof t.latencyMs !== "number"
      )
        traceProblems.push(`${at}: latencyMs ${String(t.latencyMs)}`);
      const ok = reactionAcks.filter((a) => a.round === round && a.ok).length;
      const emoji = thrown.get(round)!;
      const expected = { tomato: 0, laugh: 0, shark: 0, [emoji]: ok };
      if (JSON.stringify(reactions) !== JSON.stringify(expected))
        traceProblems.push(
          `${at}: reactions ${JSON.stringify(reactions)}, expected ${JSON.stringify(expected)}`,
        );
    } else {
      if (t.round !== total)
        traceProblems.push(`${at}: closing round ${String(t.round)}`);
      if (reactions.tomato + reactions.laugh + reactions.shark !== 0)
        traceProblems.push(`${at}: closing record counted reactions`);
    }
  });
  const lower = raw.toLowerCase();
  for (const p of fv.players)
    if (lower.includes(p.name.toLowerCase()))
      traceProblems.push(`player name "${p.name}" appears in the trace`);
  const texts = [
    ...fv.history.map((h) => h.narration),
    fv.closingReport ?? "",
    ...rounds.map((r) => String(r.narration)),
  ].filter(Boolean);
  for (const text of texts)
    if (raw.includes(text) || raw.includes(text.slice(0, 24)))
      traceProblems.push(
        `narration text appears in the trace: "${text.slice(0, 40)}…"`,
      );
  for (const h of HEADLINES)
    if (raw.includes(h))
      traceProblems.push(`headline "${h}" appears in the trace`);
  if (raw.includes(fv.code))
    traceProblems.push("room code appears in the trace");

  const boundary = probe(frames, sentGuesses);
  const summary = {
    build,
    browser: browserName,
    userAgent,
    run: RUN,
    playerName: NAME,
    bots: fv.players.filter((p) => p.bot).map((p) => p.name),
    durationMs: Date.now() - started,
    rounds,
    final: {
      winners: fv.winners.map(nameOf),
      coins: Object.fromEntries(fv.players.map((p) => [p.name, p.coins])),
      closingReport: closingText,
      awards: fv.awards.map((a) => a.title),
    },
    commands: [...acks.values()],
    trace: {
      file: TRACE_FILE,
      narrationAb: AB,
      fault: FAULT || null,
      records: records.length,
      outcomes: records.map(
        (t) =>
          `${String(t.kind)} ${String(t.round)}: ${String(t.arm)} ${String(t.outcome)} ${String(t.latencyMs)} ms`,
      ),
      problems: traceProblems,
    },
    rolesCard: { opened: rolesCardOpened, problems: rolesCardProblems },
    boundary,
    anchorProblems,
    scoringProblems,
    timingProblems,
    tutorial: { text: tutorialTurns, problems: tutorialProblems },
    colours: {
      perPlayer: Object.fromEntries(
        [...colourSeen].map(([name, seen]) => [name, Object.fromEntries(seen)]),
      ),
      rankedScoreboardSeen: rankedShot,
      problems: colourProblems,
    },
    pacing: { gameMs, rounds: pacing, problems: pacingProblems },
    pageErrors,
    screenshots,
  };
  writeFileSync(
    join(QA_DIR, `${PREFIX}-summary.json`),
    `${JSON.stringify(summary, null, 2)}\n`,
  );

  expect.soft(traceProblems, "trace check").toEqual([]);
  expect.soft(boundary.violations, "knowledge boundary").toEqual([]);
  expect
    .soft(boundary.unexpectedFields, "fields outside PlayerView")
    .toEqual([]);
  expect.soft(anchorProblems, "anchor vs receipts").toEqual([]);
  expect.soft(scoringProblems, "scoring").toEqual([]);
  expect.soft(timingProblems, "reveal timing").toEqual([]);
  expect.soft(pageErrors, "uncaught page errors").toEqual([]);
  expect.soft(tutorialProblems, "QA-1 tutorial turn range").toEqual([]);
  expect.soft(colourProblems, "QA-2 avatar colours").toEqual([]);
  expect.soft(pacingProblems, "solo pacing").toEqual([]);
  expect.soft(rolesCardProblems, "T8 roles card after round 1").toEqual([]);
  expect
    .soft(
      rolesCardOpened.map((o) => o.round),
      "T8 roles card opened once, in round 1",
    )
    .toEqual([1]);
  expect(boundary.frames, "state messages captured").toBeGreaterThan(20);
});
