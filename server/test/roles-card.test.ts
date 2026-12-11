import { describe, expect, it } from "vitest";
import type { PlayerView } from "@insider/shared";
import {
  markRolesCardShown,
  ROLES_CARD,
  rolesCardDue,
  rolesCardShown,
} from "../../client/src/onboarding";

// Design note 2026-12-10-design-to-tech.md (stakes option B), after playtest 1.
type Seat = Pick<PlayerView, "round" | "phase" | "spectating" | "ownGuess">;
const seat = (over: Partial<Seat> = {}): Seat => ({
  round: 1,
  phase: "TIP",
  ...over,
});
const words = (text: string) => text.split(/\s+/).filter(Boolean).length;

describe("roles card", () => {
  it("opens in round 1 TIP, and in round 1 GUESS before the player locks in", () => {
    expect(rolesCardDue(seat(), false)).toBe(true);
    expect(rolesCardDue(seat({ phase: "GUESS" }), false)).toBe(true);
    expect(
      rolesCardDue(
        seat({ phase: "GUESS", ownGuess: {} as PlayerView["ownGuess"] }),
        false,
      ),
    ).toBe(false);
  });

  it("never opens once shown, after round 1, at a reveal, or for a spectator", () => {
    expect(rolesCardDue(seat(), true)).toBe(false);
    expect(rolesCardDue(seat({ round: 2 }), false)).toBe(false);
    expect(rolesCardDue(seat({ phase: "REVEAL" }), false)).toBe(false);
    expect(rolesCardDue(seat({ spectating: true }), false)).toBe(false);
  });

  it("keeps the approved text: 39 words of roles, 60 with the stakes line", () => {
    expect(words(ROLES_CARD.title) + words(ROLES_CARD.roles)).toBe(39);
    expect(
      words(ROLES_CARD.title) +
        words(ROLES_CARD.roles) +
        words(ROLES_CARD.stakes),
    ).toBe(60);
    // No rule makes a Partner honest (GDD 6.1); the Nov 29 draft said so.
    expect(ROLES_CARD.roles).not.toMatch(/tells? the truth/i);
  });

  it("stays shown for the page load even when browser storage is unavailable", () => {
    markRolesCardShown();
    expect(rolesCardShown()).toBe(true);
    expect(rolesCardDue(seat(), rolesCardShown())).toBe(false);
  });
});
