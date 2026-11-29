import { describe, expect, it } from "vitest";
import { botGuessDelay } from "../src/bots/decisions.js";
import { RULES } from "../src/game/rules.js";

// Design note 2026-11-28-student-to-tech.md; one-human rule from the decision on 2026-11-28-qa-to-tech-2.md
describe("bot guess pacing", () => {
  const window = RULES.guessMs;
  const draws = [0, 0.001, 0.25, 0.5, 0.75, 0.999];

  it("locks bots 6 to 15 seconds into GUESS when one human plays", () => {
    for (const r of draws) {
      const delay = botGuessDelay(window, true, r);
      expect(delay).toBeGreaterThanOrEqual(6000);
      expect(delay).toBeLessThanOrEqual(15000);
    }
    expect(botGuessDelay(window, true, 0)).toBe(6000);
  });

  it("keeps 40 to 75 percent of the window with several humans or none", () => {
    for (const r of draws) {
      const delay = botGuessDelay(window, false, r);
      expect(delay).toBeGreaterThanOrEqual(window * 0.4);
      expect(delay).toBeLessThanOrEqual(window * 0.75);
    }
  });

  it("always lands inside the 120 second GUESS window", () => {
    for (const solo of [true, false])
      for (const r of draws)
        expect(botGuessDelay(window, solo, r)).toBeLessThan(window);
  });
});
