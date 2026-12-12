/**
 * QA: the roles card (T8), from the Design Lead's note
 * agent-team/handoffs/2026-12-10-design-to-tech.md with the student's stakes
 * option B, built in 605f8b5. Each test starts from a fresh browser context,
 * so no `insider:` key is stored, and watches every opening of the card on
 * every page load with a MutationObserver.
 *
 * Opt-in: runs only with QA_ROLES_CARD=1. Its games add records to the
 * server's trace file, which would break the trace check in
 * solo-game.spec.ts if both ran against one server.
 *
 *   cd game && QA_ROLES_CARD=1 E2E_BASE_URL=http://127.0.0.1:3312 \
 *     QA_PREFIX=g4-rc npx playwright test -c e2e/playwright.config.ts \
 *     e2e/roles-card.spec.ts [--browser=webkit]
 *
 * Environment: E2E_BASE_URL; QA_PREFIX (evidence prefix in docs/qa/, default
 * "roles-card"); QA_DEVICES (default "desktop,phone"); QA_FULL_DEVICES, the
 * devices that also play whole games for the replay and second-game checks
 * (default "phone").
 */
import {
  test,
  expect,
  type Browser,
  type BrowserContext,
  type Locator,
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
const PREFIX = process.env.QA_PREFIX ?? "roles-card";

test.skip(process.env.QA_ROLES_CARD !== "1", "set QA_ROLES_CARD=1 to run");

/** Word for word from the design note, plus line B (the student's choice). */
const TITLE = "Partner or Shark?";
const EXPECTED_PARAGRAPHS = [
  "Each round, one player is the Insider and knows where the stock goes. They are secretly a Partner (earns when guessers are right) or a Shark (earns when guessers are wrong). Suspect a Shark? Call it.",
  "Stake 100, 200, or All In 300 (once per game). A right pick earns your stake; a wrong pick loses it.",
  "The room timer keeps running while this card is open.",
];
const BUTTON = "Got it";
const MIN_TARGET_PX = 44;

const DEVICES = {
  desktop: {
    viewport: { width: 1280, height: 900 },
    hasTouch: false,
    isMobile: false,
  },
  phone: {
    viewport: { width: 375, height: 667 },
    hasTouch: true,
    isMobile: true,
  },
} as const;
type DeviceName = keyof typeof DEVICES;
const list = (value: string | undefined, fallback: string) =>
  (value ?? fallback)
    .split(",")
    .map((s) => s.trim())
    .filter((s): s is DeviceName => s in DEVICES);
const RUN_DEVICES = list(process.env.QA_DEVICES, "desktop,phone");
const FULL_DEVICES = list(process.env.QA_FULL_DEVICES, "phone");

type Frame = { at: number; view: PlayerView };
/** A Socket.IO packet the page sent: type "2" is an event, "3" an ack. */
type Sent = { at: number; packet: string; event: string };
type Opened = { at: number; path: string };
type Player = {
  context: BrowserContext;
  page: Page;
  frames: Frame[];
  sent: Sent[];
  opened: Opened[];
  pageErrors: string[];
};

function parsePackets(payload: string, at: number, out: Sent[]) {
  for (const packet of payload.split("\x1e")) {
    // Engine.IO "4" is a message; ping and pong ("2", "3") are not.
    if (!packet.startsWith("4")) continue;
    let event = "";
    const m = /^4(\d)(\d*)(\[[\s\S]*)?$/.exec(packet);
    if (m?.[3])
      try {
        const data: unknown = JSON.parse(m[3]);
        if (Array.isArray(data)) {
          event = String(data[0]);
          const cmd = data[1] as { action?: { type?: string } } | undefined;
          if (event === "command" && cmd?.action?.type)
            event += `:${cmd.action.type}`;
        }
      } catch {
        /* not JSON */
      }
    out.push({ at, packet: packet.slice(0, 80), event });
  }
}

/** Every "state" received and every Socket.IO message sent (WS or polling). */
function capture(page: Page) {
  const frames: Frame[] = [];
  const sent: Sent[] = [];
  const takeState = (payload: string) => {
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
  page.on("websocket", (ws) => {
    ws.on("framereceived", ({ payload }) => {
      if (typeof payload === "string") takeState(payload);
    });
    ws.on("framesent", ({ payload }) => {
      if (typeof payload === "string") parsePackets(payload, Date.now(), sent);
    });
  });
  page.on("request", (req) => {
    if (req.url().includes("/socket.io/") && req.method() === "POST")
      parsePackets(req.postData() ?? "", Date.now(), sent);
  });
  page.on("response", async (res) => {
    if (!res.url().includes("/socket.io/") || res.request().method() !== "GET")
      return;
    try {
      takeState(await res.text());
    } catch {
      /* body no longer available */
    }
  });
  return { frames, sent };
}

async function newPlayer(
  browser: Browser,
  device: DeviceName,
  colorScheme: "light" | "dark" = "light",
): Promise<Player> {
  const context = await browser.newContext({
    ...DEVICES[device],
    colorScheme,
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:5173",
  });
  const opened: Opened[] = [];
  await context.exposeBinding("__qaRolesCardOpened", (_src, path: string) => {
    opened.push({ at: Date.now(), path });
  });
  await context.addInitScript((title: string) => {
    let open = false;
    const check = () => {
      const d = document.querySelector<HTMLDialogElement>(
        `dialog[aria-label="${title}"]`,
      );
      const now = Boolean(d?.open);
      if (now && !open)
        (
          window as unknown as { __qaRolesCardOpened?: (p: string) => void }
        ).__qaRolesCardOpened?.(location.pathname);
      open = now;
    };
    new MutationObserver(check).observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["open"],
    });
  }, TITLE);
  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  return { context, page, ...capture(page), opened, pageErrors };
}

async function waitForView(
  frames: Frame[],
  pred: (v: PlayerView) => boolean,
  timeout: number,
  message: string,
  from = 0,
): Promise<PlayerView> {
  let found: PlayerView | undefined;
  await expect
    .poll(
      () => {
        found = frames
          .slice(from)
          .reverse()
          .find((f) => pred(f.view))?.view;
        return Boolean(found);
      },
      { timeout, message, intervals: [200] },
    )
    .toBe(true);
  return found!;
}

/** Tap on the phone (touch on), click on the desktop. */
const press = async (device: DeviceName, target: Locator) =>
  DEVICES[device].hasTouch ? target.tap() : target.click();

/** Home → Play solo → (tutorial) → the new game's round 1. */
async function startSolo(
  p: Player,
  name: string,
  tutorial: boolean,
  oldGames: Set<string> = new Set(),
) {
  await p.page.goto("/");
  await p.page.getByRole("button", { name: /Play solo vs bots/ }).click();
  const dialog = p.page.getByRole("dialog", {
    name: "What should we call you?",
  });
  await dialog.getByLabel("Your display name").fill(name);
  await dialog.getByRole("button", { name: /Play solo/ }).click();
  if (tutorial)
    await p.page
      .getByRole("dialog", { name: "A little insider knowledge." })
      .getByRole("button", { name: "Skip introduction" })
      .click();
  return waitForView(
    p.frames,
    (v) =>
      v.round === 1 &&
      (v.phase === "TIP" || v.phase === "GUESS") &&
      !oldGames.has(v.gameId!),
    20_000,
    "the solo game never started",
  );
}

/** Play one round as fast as possible: tip the truth, or follow at 100. */
async function playRound(p: Player, gameId: string, n: number) {
  const v = await waitForView(
    p.frames,
    (x) =>
      x.gameId === gameId &&
      x.round === n &&
      (x.phase === "TIP" || x.phase === "GUESS"),
    150_000,
    `round ${n} never opened`,
  );
  if (v.insiderId === v.me) {
    const tip = await waitForView(
      p.frames,
      (x) => x.gameId === gameId && x.round === n && x.phase === "TIP",
      10_000,
      `round ${n}: no TIP state for the human Insider`,
    );
    const panel = p.page.locator(".tip-panel");
    await panel
      .getByRole("button", {
        name: tip.secrets!.direction === "UP" ? /BUY/ : /SELL/,
      })
      .click();
    await panel.locator("button.primary").click();
  } else {
    const g = await waitForView(
      p.frames,
      (x) => x.gameId === gameId && x.round === n && x.phase === "GUESS",
      75_000,
      `round ${n}: GUESS never opened`,
    );
    const panel = p.page.locator(".guess-panel");
    await panel
      .getByRole("button", { name: g.tip!.direction, exact: true })
      .click();
    await panel.locator(".stake-row button").first().click();
    await panel.locator("button.primary").click();
  }
  await waitForView(
    p.frames,
    (x) => x.gameId === gameId && x.round === n && x.phase === "REVEAL",
    140_000,
    `round ${n} never revealed`,
  );
  return v;
}

/** The card's words, as shown. */
async function cardText(page: Page) {
  const card = page.getByRole("dialog", { name: TITLE });
  return {
    title: (await card.locator("h2").innerText()).trim(),
    paragraphs: (await card.locator("p").allInnerTexts()).map((s) => s.trim()),
    buttons: (await card.locator("button").allInnerTexts()).map((s) =>
      s.trim(),
    ),
    closeLabel: await card
      .locator(".modal-top button")
      .getAttribute("aria-label"),
  };
}

function textProblems(t: Awaited<ReturnType<typeof cardText>>) {
  const out: string[] = [];
  if (t.title !== TITLE) out.push(`title "${t.title}"`);
  if (JSON.stringify(t.paragraphs) !== JSON.stringify(EXPECTED_PARAGRAPHS))
    out.push(`paragraphs ${JSON.stringify(t.paragraphs)}`);
  if (!t.buttons.includes(BUTTON)) out.push(`buttons ${t.buttons.join("|")}`);
  const words = [t.title, ...EXPECTED_PARAGRAPHS.slice(0, 2)]
    .join(" ")
    .split(/\s+/).length;
  if (words !== 60) out.push(`title + roles + stakes = ${words} words`);
  return out;
}

/** Fit at this size: no sideways scroll, card and button fully on screen. */
async function layout(page: Page) {
  return page.evaluate(
    ({ title, button }) => {
      const rect = (e: Element) => {
        const r = e.getBoundingClientRect();
        return {
          left: Math.round(r.left * 10) / 10,
          top: Math.round(r.top * 10) / 10,
          right: Math.round(r.right * 10) / 10,
          bottom: Math.round(r.bottom * 10) / 10,
          width: Math.round(r.width * 10) / 10,
          height: Math.round(r.height * 10) / 10,
        };
      };
      const d = document.querySelector<HTMLDialogElement>(
        `dialog[aria-label="${title}"]`,
      )!;
      const b = [...d.querySelectorAll("button")].find(
        (x) => x.textContent?.trim() === button,
      )!;
      const br = b.getBoundingClientRect();
      const hit = document.elementFromPoint(
        br.left + br.width / 2,
        br.top + br.height / 2,
      );
      return {
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        docScrollWidth: document.documentElement.scrollWidth,
        docClientWidth: document.documentElement.clientWidth,
        dialog: rect(d),
        dialogScrollHeight: d.scrollHeight,
        dialogClientHeight: d.clientHeight,
        dialogScrollWidth: d.scrollWidth,
        dialogClientWidth: d.clientWidth,
        button: rect(b),
        buttonOnTop: Boolean(hit && (hit === b || b.contains(hit))),
        theme: document.documentElement.dataset.theme ?? "",
        background: getComputedStyle(d).backgroundColor,
        color: getComputedStyle(d).color,
      };
    },
    { title: TITLE, button: BUTTON },
  );
}

function layoutProblems(l: Awaited<ReturnType<typeof layout>>) {
  const out: string[] = [];
  if (l.docScrollWidth > l.docClientWidth)
    out.push(
      `page scrolls sideways: ${l.docScrollWidth} > ${l.docClientWidth}`,
    );
  if (l.dialogScrollWidth > l.dialogClientWidth)
    out.push(`card scrolls sideways: ${l.dialogScrollWidth}`);
  const inView = (r: typeof l.dialog) =>
    r.left >= 0 &&
    r.top >= 0 &&
    r.right <= l.innerWidth &&
    r.bottom <= l.innerHeight;
  if (!inView(l.dialog))
    out.push(`card off screen ${JSON.stringify(l.dialog)}`);
  if (!inView(l.button))
    out.push(`button off screen ${JSON.stringify(l.button)}`);
  if (l.button.top < l.dialog.top || l.button.bottom > l.dialog.bottom)
    out.push("button clipped by the card");
  if (l.button.height < MIN_TARGET_PX)
    out.push(`button ${l.button.height} px tall`);
  if (!l.buttonOnTop) out.push("button covered at its centre");
  return out;
}

const timerSeconds = async (page: Page) =>
  Number(
    /(\d+) seconds remaining/.exec(
      (await page.locator(".round-bar .timer").getAttribute("aria-label")) ??
        "",
    )?.[1] ?? NaN,
  );

/** Socket.IO messages sent from `from` to `to` (ms since epoch). */
const sentBetween = (p: Player, from: number, to: number) =>
  p.sent.filter((s) => s.at >= from && s.at <= to);

/**
 * Dismiss the card, then watch the socket for 2 s. The client's own clock
 * sync ("clock", every 30 s) is reported but is not caused by the card.
 */
async function dismiss(
  p: Player,
  device: DeviceName,
  how: "button" | "close" | "escape",
) {
  const card = p.page.getByRole("dialog", { name: TITLE });
  const before = p.frames.at(-1)!.view;
  const t0 = Date.now();
  if (how === "escape") await p.page.keyboard.press("Escape");
  else
    await press(
      device,
      how === "button"
        ? card.getByRole("button", { name: BUTTON })
        : card.getByRole("button", { name: "Close" }),
    );
  await expect(card).toBeHidden();
  await p.page.waitForTimeout(2_000);
  const after = p.frames.at(-1)!.view;
  const messages = sentBetween(p, t0 - 50, Date.now());
  return {
    how,
    messages,
    nonClockMessages: messages.filter((m) => m.event !== "clock"),
    phaseEndsAtBefore: before.phaseEndsAt,
    phaseEndsAtAfter: after.phaseEndsAt,
    samePhase:
      before.round === after.round &&
      before.phase === after.phase &&
      before.gameId === after.gameId,
  };
}

const build = () =>
  execSync("git rev-parse --short HEAD", { cwd: REPO }).toString().trim();
const save = (name: string, data: unknown) =>
  writeFileSync(join(QA_DIR, name), `${JSON.stringify(data, null, 2)}\n`);

for (const device of RUN_DEVICES) {
  test.describe(device, () => {
    test(`${device}: fresh solo game, light theme: text, fit, "Got it", timer, reload, round 2`, async ({
      browser,
      browserName,
    }) => {
      test.setTimeout(6 * 60_000);
      mkdirSync(QA_DIR, { recursive: true });
      const tag = `${PREFIX}-${browserName}-${device}`;
      const p = await newPlayer(browser, device, "light");
      const problems: string[] = [];
      const first = await startSolo(p, "Card Light", true);
      const gameId = first.gameId!;
      const card = p.page.getByRole("dialog", { name: TITLE });
      await expect(card, "the card opens in round 1").toBeVisible({
        timeout: 5_000,
      });
      const seat = first.insiderId === first.me ? "insider" : "guesser";
      const behind = await p.page
        .locator(seat === "insider" ? ".micro" : ".eyebrow")
        .filter({
          hasText:
            seat === "insider" ? "YOU ARE THE INSIDER" : "INFORMATION IS POWER",
        })
        .count();
      if (!behind) problems.push(`no ${seat} screen behind the card`);
      const text = await cardText(p.page);
      problems.push(...textProblems(text));
      const fit = await layout(p.page);
      problems.push(...layoutProblems(fit));
      if (fit.theme !== "light") problems.push(`theme ${fit.theme}`);
      await p.page.screenshot({ path: join(QA_DIR, `${tag}-light.png`) });
      // The timer counts while the card is open, and after it closes.
      const timerOpen0 = await timerSeconds(p.page);
      await p.page.waitForTimeout(2_200);
      const timerOpen1 = await timerSeconds(p.page);
      const closed = await dismiss(p, device, "button");
      const timerClosed = await timerSeconds(p.page);
      if (!(timerOpen1 < timerOpen0))
        problems.push(`timer ${timerOpen0} → ${timerOpen1} while open`);
      if (!(timerClosed < timerOpen1))
        problems.push(`timer ${timerOpen1} → ${timerClosed} after closing`);
      if (closed.nonClockMessages.length)
        problems.push(
          `sent on dismiss: ${closed.nonClockMessages.map((m) => m.event || m.packet).join(", ")}`,
        );
      if (closed.phaseEndsAtBefore !== closed.phaseEndsAtAfter)
        problems.push("phaseEndsAt changed on dismiss");
      const stored = await p.page.evaluate(() =>
        localStorage.getItem("insider:rolesCard"),
      );
      if (stored !== "true") problems.push(`insider:rolesCard = ${stored}`);
      // Reload during round 1: still round 1, the card would be due, it stays shut.
      const beforeReload = p.frames.length;
      await p.page.reload();
      const back = await waitForView(
        p.frames,
        (v) => v.gameId === gameId,
        20_000,
        "no state after the reload",
        beforeReload,
      );
      await p.page.waitForTimeout(3_000);
      const afterReload = p.frames.at(-1)!.view;
      const reload = {
        round: afterReload.round,
        phase: afterReload.phase,
        ownGuess: Boolean(afterReload.ownGuess),
        wouldBeDue:
          afterReload.round === 1 &&
          (afterReload.phase === "TIP" ||
            (afterReload.phase === "GUESS" && !afterReload.ownGuess)),
        cardOpen: await card.count(),
        firstStateAfterReload: { round: back.round, phase: back.phase },
      };
      if (!reload.wouldBeDue)
        problems.push(
          `reload landed in round ${reload.round} ${reload.phase}: not a round 1 check`,
        );
      if (reload.cardOpen) problems.push("the card reopened after the reload");
      // Rounds 1 and 2, then round 2's reveal: the card never opens again.
      const r1 = await playRound(p, gameId, 1);
      const r2 = await playRound(p, gameId, 2);
      if (p.opened.length !== 1)
        problems.push(
          `the card opened ${p.opened.length} times: ${JSON.stringify(p.opened)}`,
        );
      await p.page.screenshot({ path: join(QA_DIR, `${tag}-round2.png`) });
      save(`${tag}-light.json`, {
        build: build(),
        browser: browserName,
        userAgent: await p.page.evaluate(() => navigator.userAgent),
        device: DEVICES[device],
        seat,
        text,
        layout: fit,
        timer: { timerOpen0, timerOpen1, timerClosed },
        dismiss: closed,
        reload,
        rounds: [
          { round: 1, humanInsider: r1.insiderId === r1.me },
          { round: 2, humanInsider: r2.insiderId === r2.me },
        ],
        opened: p.opened,
        pageErrors: p.pageErrors,
        problems,
      });
      await p.context.close();
      expect.soft(p.pageErrors, "page errors").toEqual([]);
      expect(problems).toEqual([]);
    });

    test(`${device}: fresh solo game, dark theme: fit, and dismissed by ${device === "phone" ? "the close control" : "Escape"}`, async ({
      browser,
      browserName,
    }) => {
      test.setTimeout(2 * 60_000);
      mkdirSync(QA_DIR, { recursive: true });
      const tag = `${PREFIX}-${browserName}-${device}`;
      const p = await newPlayer(browser, device, "dark");
      const problems: string[] = [];
      await startSolo(p, "Card Dark", true);
      const card = p.page.getByRole("dialog", { name: TITLE });
      await expect(card).toBeVisible({ timeout: 5_000 });
      const text = await cardText(p.page);
      problems.push(...textProblems(text));
      const fit = await layout(p.page);
      problems.push(...layoutProblems(fit));
      if (fit.theme !== "dark") problems.push(`theme ${fit.theme}`);
      await p.page.screenshot({ path: join(QA_DIR, `${tag}-dark.png`) });
      const closed = await dismiss(
        p,
        device,
        device === "phone" ? "close" : "escape",
      );
      if (closed.nonClockMessages.length)
        problems.push(
          `sent on dismiss: ${closed.nonClockMessages.map((m) => m.event || m.packet).join(", ")}`,
        );
      if (!closed.samePhase) problems.push("the phase changed on dismiss");
      save(`${tag}-dark.json`, {
        build: build(),
        browser: browserName,
        device: DEVICES[device],
        text,
        layout: fit,
        dismiss: closed,
        opened: p.opened,
        pageErrors: p.pageErrors,
        problems,
      });
      await p.context.close();
      expect.soft(p.pageErrors, "page errors").toEqual([]);
      expect(problems).toEqual([]);
    });

    test(`${device}: created room: identical card on the Insider seat and a guesser seat`, async ({
      browser,
      browserName,
    }) => {
      test.setTimeout(3 * 60_000);
      mkdirSync(QA_DIR, { recursive: true });
      const tag = `${PREFIX}-${browserName}-${device}`;
      const host = await newPlayer(browser, device, "light");
      const guest = await newPlayer(browser, device, "light");
      const problems: string[] = [];
      await host.page.goto("/");
      await host.page.getByRole("button", { name: /Create a room/ }).click();
      const create = host.page.getByRole("dialog", {
        name: "Assemble your trading floor.",
      });
      await create.getByLabel("Your display name").fill("Host Card");
      await create.getByRole("button", { name: /Create room/ }).click();
      const lobby = await waitForView(
        host.frames,
        (v) => v.phase === "LOBBY",
        15_000,
        "the room was never created",
      );
      await guest.page.goto(`/r/${lobby.code}`);
      const seat = guest.page.getByRole("dialog", {
        name: "Your seat is waiting.",
      });
      await seat.getByLabel("Your display name").fill("Guest Card");
      await seat.getByRole("button", { name: /Take my seat/ }).click();
      await waitForView(
        host.frames,
        (v) => v.phase === "LOBBY" && v.players.length === 2,
        15_000,
        "the guest never joined",
      );
      if (host.opened.length || guest.opened.length)
        problems.push("the card opened in the lobby");
      await host.page
        .getByRole("button", { name: /Ring the opening bell/ })
        .click();
      const hv = await waitForView(
        host.frames,
        (v) => v.phase === "TIP" && v.round === 1,
        20_000,
        "the game never started (host)",
      );
      const gv = await waitForView(
        guest.frames,
        (v) => v.phase === "TIP" && v.round === 1,
        20_000,
        "the game never started (guest)",
      );
      expect(hv.solo, "a created room").toBe(false);
      const seats = {
        host: hv.insiderId === hv.me ? "insider" : "guesser",
        guest: gv.insiderId === gv.me ? "insider" : "guesser",
      };
      if (seats.host === seats.guest)
        problems.push(`both seats are ${seats.host}s in round 1`);
      const texts: Record<string, Awaited<ReturnType<typeof cardText>>> = {};
      const fits: Record<string, Awaited<ReturnType<typeof layout>>> = {};
      for (const [who, p] of [
        ["host", host],
        ["guest", guest],
      ] as const) {
        const card = p.page.getByRole("dialog", { name: TITLE });
        await expect(card, `card on the ${who}'s seat`).toBeVisible({
          timeout: 5_000,
        });
        const s = seats[who];
        const behind = await p.page
          .locator(s === "insider" ? ".micro" : ".eyebrow")
          .filter({
            hasText:
              s === "insider" ? "YOU ARE THE INSIDER" : "INFORMATION IS POWER",
          })
          .count();
        if (!behind) problems.push(`${who}: no ${s} screen behind the card`);
        texts[who] = await cardText(p.page);
        problems.push(...textProblems(texts[who]).map((x) => `${who}: ${x}`));
        fits[who] = await layout(p.page);
        problems.push(...layoutProblems(fits[who]).map((x) => `${who}: ${x}`));
        await p.page.screenshot({
          path: join(QA_DIR, `${tag}-room-${s}.png`),
        });
      }
      const hostCard = await host.page
        .getByRole("dialog", { name: TITLE })
        .innerText();
      const guestCard = await guest.page
        .getByRole("dialog", { name: TITLE })
        .innerText();
      if (hostCard !== guestCard)
        problems.push("the two seats show different text");
      const closedHost = await dismiss(host, device, "button");
      const closedGuest = await dismiss(guest, device, "button");
      for (const [who, c] of [
        ["host", closedHost],
        ["guest", closedGuest],
      ] as const)
        if (c.nonClockMessages.length)
          problems.push(
            `${who}: sent on dismiss: ${c.nonClockMessages.map((m) => m.event || m.packet).join(", ")}`,
          );
      save(`${tag}-room.json`, {
        build: build(),
        browser: browserName,
        device: DEVICES[device],
        seats,
        sameInnerText: hostCard === guestCard,
        texts,
        layout: fits,
        dismiss: { host: closedHost, guest: closedGuest },
        opened: { host: host.opened, guest: guest.opened },
        pageErrors: [...host.pageErrors, ...guest.pageErrors],
        problems,
      });
      await host.context.close();
      await guest.context.close();
      expect(problems).toEqual([]);
    });

    test(`${device}: Watch bots play never shows the card`, async ({
      browser,
      browserName,
    }) => {
      test.setTimeout(4 * 60_000);
      mkdirSync(QA_DIR, { recursive: true });
      const tag = `${PREFIX}-${browserName}-${device}`;
      const p = await newPlayer(browser, device, "light");
      await p.page.goto("/");
      await p.page.getByRole("button", { name: /Watch bots play/ }).click();
      await p.page
        .getByRole("dialog", { name: "Build your bot matchup." })
        .getByRole("button", { name: /Start watching/ })
        .click();
      const tip = await waitForView(
        p.frames,
        (v) => v.round === 1 && v.phase === "TIP",
        20_000,
        "the watch game never started",
      );
      await p.page.screenshot({ path: join(QA_DIR, `${tag}-watch-tip.png`) });
      // QA_WATCH_SHORT=1 watches TIP and the first 10 s of GUESS only.
      const short = process.env.QA_WATCH_SHORT === "1";
      const rv = await waitForView(
        p.frames,
        (v) => v.round === 1 && v.phase === (short ? "GUESS" : "REVEAL"),
        150_000,
        short ? "GUESS never opened" : "round 1 never revealed",
      );
      if (short) await p.page.waitForTimeout(10_000);
      const stored = await p.page.evaluate(() =>
        localStorage.getItem("insider:rolesCard"),
      );
      const result = {
        build: build(),
        browser: browserName,
        device: DEVICES[device],
        spectating: tip.spectating,
        watchedUntil: short ? "GUESS + 10 s" : "REVEAL",
        watchedMs:
          rv.phaseStartedAt - tip.phaseStartedAt + (short ? 10_000 : 0),
        opened: p.opened,
        stored,
        pageErrors: p.pageErrors,
      };
      save(`${tag}-watch.json`, result);
      await p.context.close();
      expect(tip.spectating, "a watch room").toBe(true);
      expect(p.opened, "the card never opened").toEqual([]);
      expect(stored, "insider:rolesCard never written").toBeNull();
    });

    test(`${device}: two-round created room: "Trade another round", a second game, then cleared storage`, async ({
      browser,
      browserName,
    }) => {
      test.setTimeout(5 * 60_000);
      mkdirSync(QA_DIR, { recursive: true });
      const tag = `${PREFIX}-${browserName}-${device}`;
      const p = await newPlayer(browser, device, "light");
      const problems: string[] = [];
      const steps: Record<string, unknown>[] = [];
      const card = p.page.getByRole("dialog", { name: TITLE });
      const games = new Set<string>();
      // One human and one bot, one Insider turn each: a 2-round game.
      await p.page.goto("/");
      await p.page.getByRole("button", { name: /Create a room/ }).click();
      const create = p.page.getByRole("dialog", {
        name: "Assemble your trading floor.",
      });
      await create.getByLabel("Your display name").fill("Replay Card");
      await create.getByRole("button", { name: /Create room/ }).click();
      await waitForView(
        p.frames,
        (v) => v.phase === "LOBBY",
        15_000,
        "the room was never created",
      );
      await p.page
        .getByRole("button", { name: /Add a bot to the table/ })
        .click();
      await p.page
        .getByRole("dialog", { name: "Choose your company." })
        .locator("button.bot-option:enabled")
        .first()
        .click();
      await waitForView(
        p.frames,
        (v) => v.phase === "LOBBY" && v.players.length === 2,
        10_000,
        "the bot never joined",
      );
      await p.page.getByLabel("Insider turns per player").selectOption("1");
      await waitForView(
        p.frames,
        (v) => v.phase === "LOBBY" && v.insiderTurns === 1,
        10_000,
        "Insider turns never changed",
      );
      await press(
        device,
        p.page.getByRole("button", { name: /Ring the opening bell/ }),
      );
      const g1 = await waitForView(
        p.frames,
        (v) => v.round === 1 && (v.phase === "TIP" || v.phase === "GUESS"),
        20_000,
        "the game never started",
      );
      games.add(g1.gameId!);
      await expect(card).toBeVisible({ timeout: 5_000 });
      await press(device, card.getByRole("button", { name: BUTTON }));
      await expect(card).toBeHidden();
      for (let n = 1; n <= g1.totalRounds; n++)
        await playRound(p, g1.gameId!, n);
      await waitForView(
        p.frames,
        (v) => v.gameId === g1.gameId && v.phase === "FINAL",
        20_000,
        "FINAL never arrived",
      );
      await expect(p.page.locator(".final-page")).toBeVisible();
      await p.page.screenshot({ path: join(QA_DIR, `${tag}-final.png`) });
      steps.push({
        step: `game 1 (${g1.totalRounds} rounds) to FINAL`,
        opened: p.opened.length,
      });
      if (p.opened.length !== 1)
        problems.push(`game 1: the card opened ${p.opened.length} times`);
      // "Trade another round": a created room goes back to its lobby
      // (manager.ts, "replay"); the host rings the bell for game 2.
      const beforeReplay = p.frames.length;
      await press(
        device,
        p.page.getByRole("button", { name: /Trade another round/ }),
      );
      await waitForView(
        p.frames,
        (v) => v.phase === "LOBBY",
        20_000,
        "the room never returned to its lobby",
        beforeReplay,
      );
      if (p.opened.length !== 1)
        problems.push("the card opened in the lobby after the replay");
      await press(
        device,
        p.page.getByRole("button", { name: /Ring the opening bell/ }),
      );
      const g2 = await waitForView(
        p.frames,
        (v) =>
          v.round === 1 &&
          (v.phase === "TIP" || v.phase === "GUESS") &&
          !games.has(v.gameId!),
        20_000,
        "the replay never started",
      );
      games.add(g2.gameId!);
      await p.page.waitForTimeout(4_000);
      await p.page.screenshot({
        path: join(QA_DIR, `${tag}-replay-round1.png`),
      });
      steps.push({
        step: "Trade another round: 4 s into round 1",
        sameRoom: g2.code === g1.code,
        phase: p.frames.at(-1)!.view.phase,
        opened: p.opened.length,
      });
      if (p.opened.length !== 1)
        problems.push("the card opened after Trade another round");
      // A second game: back home, then Play solo.
      await press(device, p.page.getByRole("button", { name: "Insider home" }));
      await expect(
        p.page.getByRole("button", { name: /Play solo vs bots/ }),
      ).toBeVisible();
      const g3 = await startSolo(p, "Replay Card", true, games);
      games.add(g3.gameId!);
      await p.page.waitForTimeout(4_000);
      steps.push({
        step: "second game (solo): 4 s into round 1",
        phase: p.frames.at(-1)!.view.phase,
        opened: p.opened.length,
      });
      if (p.opened.length !== 1)
        problems.push("the card opened in a second game");
      // Clear site data (localStorage), then a new solo game: it opens again.
      await press(device, p.page.getByRole("button", { name: "Insider home" }));
      await expect(
        p.page.getByRole("button", { name: /Play solo vs bots/ }),
      ).toBeVisible();
      await p.page.evaluate(() => localStorage.clear());
      const g4 = await startSolo(p, "Replay Card", true, games);
      games.add(g4.gameId!);
      await expect(card, "the card after clearing storage").toBeVisible({
        timeout: 5_000,
      });
      problems.push(...textProblems(await cardText(p.page)));
      await p.page.screenshot({
        path: join(QA_DIR, `${tag}-after-clear.png`),
      });
      steps.push({
        step: "storage cleared, new solo game",
        opened: p.opened.length,
      });
      if (p.opened.length !== 2)
        problems.push(
          `after clearing, the card opened ${p.opened.length - 1} times`,
        );
      // The socket capture must see commands, or "nothing sent" proves nothing.
      const sentEvents = p.sent.map((s) => s.event || s.packet.slice(0, 2));
      if (!sentEvents.some((e) => e.startsWith("command:")))
        problems.push("the socket capture saw no command at all");
      save(`${tag}-replay.json`, {
        build: build(),
        browser: browserName,
        device: DEVICES[device],
        games: [...games].map((g) => g.slice(0, 8)),
        steps,
        opened: p.opened,
        sentEvents,
        pageErrors: p.pageErrors,
        problems,
      });
      await p.context.close();
      expect.soft(p.pageErrors, "page errors").toEqual([]);
      expect(problems).toEqual([]);
    });

    if (FULL_DEVICES.includes(device))
      test(`${device}: whole solo game, "Trade another round", a second game, then cleared storage`, async ({
        browser,
        browserName,
      }) => {
        test.setTimeout(12 * 60_000);
        mkdirSync(QA_DIR, { recursive: true });
        const tag = `${PREFIX}-${browserName}-${device}`;
        const p = await newPlayer(browser, device, "light");
        const problems: string[] = [];
        const steps: Record<string, unknown>[] = [];
        const card = p.page.getByRole("dialog", { name: TITLE });
        const games = new Set<string>();
        // Game 1: the card opens in round 1, and only then.
        const g1 = await startSolo(p, "Card Full", true);
        games.add(g1.gameId!);
        await expect(card).toBeVisible({ timeout: 5_000 });
        await press(device, card.getByRole("button", { name: BUTTON }));
        await expect(card).toBeHidden();
        for (let n = 1; n <= g1.totalRounds; n++)
          await playRound(p, g1.gameId!, n);
        await waitForView(
          p.frames,
          (v) => v.gameId === g1.gameId && v.phase === "FINAL",
          20_000,
          "FINAL never arrived",
        );
        await expect(p.page.locator(".final-page")).toBeVisible();
        await p.page.screenshot({
          path: join(QA_DIR, `${tag}-final.png`),
          fullPage: true,
        });
        steps.push({ step: "game 1 to FINAL", opened: p.opened.length });
        if (p.opened.length !== 1)
          problems.push(`game 1: the card opened ${p.opened.length} times`);
        // "Trade another round": a new game in the same room.
        await press(
          device,
          p.page.getByRole("button", { name: /Trade another round/ }),
        );
        const g2 = await waitForView(
          p.frames,
          (v) =>
            v.round === 1 &&
            (v.phase === "TIP" || v.phase === "GUESS") &&
            !games.has(v.gameId!),
          20_000,
          "the replay never started",
        );
        games.add(g2.gameId!);
        await p.page.waitForTimeout(3_000);
        await playRound(p, g2.gameId!, 1);
        steps.push({
          step: "Trade another round, round 1 to REVEAL",
          room: g2.code === g1.code ? "same room" : "other room",
          opened: p.opened.length,
        });
        if (p.opened.length !== 1)
          problems.push("the card opened after Trade another round");
        await p.page.screenshot({
          path: join(QA_DIR, `${tag}-replay-round1.png`),
        });
        // A second solo game, from the home screen.
        await press(
          device,
          p.page.getByRole("button", { name: "Insider home" }),
        );
        await expect(
          p.page.getByRole("button", { name: /Play solo vs bots/ }),
        ).toBeVisible();
        const g3 = await startSolo(p, "Card Full", false, games);
        games.add(g3.gameId!);
        await p.page.waitForTimeout(3_000);
        await playRound(p, g3.gameId!, 1);
        steps.push({
          step: "new solo game, round 1 to REVEAL",
          room: g3.code === g1.code ? "same room" : "other room",
          opened: p.opened.length,
        });
        if (p.opened.length !== 1)
          problems.push("the card opened in a second game");
        // Clear site data (localStorage), then a new solo game: it opens again.
        await press(
          device,
          p.page.getByRole("button", { name: "Insider home" }),
        );
        await expect(
          p.page.getByRole("button", { name: /Play solo vs bots/ }),
        ).toBeVisible();
        await p.page.evaluate(() => localStorage.clear());
        const g4 = await startSolo(p, "Card Full", true, games);
        games.add(g4.gameId!);
        await expect(card, "the card after clearing storage").toBeVisible({
          timeout: 5_000,
        });
        const text = await cardText(p.page);
        problems.push(...textProblems(text));
        await p.page.screenshot({
          path: join(QA_DIR, `${tag}-after-clear.png`),
        });
        steps.push({
          step: "storage cleared, new solo game",
          opened: p.opened.length,
        });
        if (p.opened.length !== 2)
          problems.push(
            `after clearing, the card opened ${p.opened.length - 1} more times`,
          );
        save(`${tag}-full.json`, {
          build: build(),
          browser: browserName,
          device: DEVICES[device],
          games: [...games].map((g) => g.slice(0, 8)),
          steps,
          opened: p.opened,
          pageErrors: p.pageErrors,
          problems,
        });
        await p.context.close();
        expect.soft(p.pageErrors, "page errors").toEqual([]);
        expect(problems).toEqual([]);
      });
  });
}
