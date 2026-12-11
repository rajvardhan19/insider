import type { PlayerView } from "@insider/shared";
import { readSaved, save } from "./net/connection";

/**
 * The roles card (design note 2026-12-10-design-to-tech.md, stakes option B).
 * After playtest 1, P1 was unsure about Partner, Shark, and the stakes until the
 * first reveal. The card opens once per browser, in round 1, on every playing
 * seat. Its text is constant, so it reveals no one's role.
 */
export const ROLES_CARD = {
  title: "Partner or Shark?",
  roles:
    "Each round, one player is the Insider and knows where the stock goes. They are secretly a Partner (earns when guessers are right) or a Shark (earns when guessers are wrong). Suspect a Shark? Call it.",
  stakes:
    "Stake 100, 200, or All In 300 (once per game). A right pick earns your stake; a wrong pick loses it.",
  timer: "The room timer keeps running while this card is open.",
  button: "Got it",
} as const;

export const ROLES_CARD_KEY = "insider:rolesCard";

// If storage is blocked, the card still opens at most once per page load.
let shownThisLoad = false;

export function rolesCardShown() {
  return shownThisLoad || readSaved(ROLES_CARD_KEY) === "true";
}

/** Marked when the card opens, so a reload mid-round does not bring it back. */
export function markRolesCardShown() {
  shownThisLoad = true;
  save(ROLES_CARD_KEY, "true");
}

/**
 * Whether the card should open now. Reads only public round state: never the
 * seat's role, its secrets, or whether this seat is the Insider.
 */
export function rolesCardDue(
  view: Pick<PlayerView, "round" | "phase" | "spectating" | "ownGuess">,
  shown: boolean,
) {
  if (shown || view.spectating || view.round !== 1) return false;
  if (view.phase === "TIP") return true;
  return view.phase === "GUESS" && !view.ownGuess;
}
