import { describe, expect, it } from "vitest";
import { COMEDY, copy } from "@insider/shared";

// T22: the reveal punchline read "1 investors bought …" in the G2/G3 recording game.
describe("reveal microcopy agrees with its count", () => {
  const spots = ["fooled", "partner"] as const;

  it("uses the singular noun for a count of 1 in every line", () => {
    for (const spot of spots) {
      COMEDY.microcopy[spot].forEach((_, seed) => {
        const line = copy(spot, seed, { name: "Ana", count: 1 });
        expect(line).not.toMatch(
          /\b1 (very expensive )?(investors|people|surprises)\b/,
        );
        expect(line).not.toMatch(/\{\w+\}/);
      });
    }
  });

  it("uses the plural noun for larger counts", () => {
    expect(copy("fooled", 1, { name: "Ana", count: 1 })).toBe(
      "1 investor bought Ana’s plot twist.",
    );
    expect(copy("fooled", 1, { name: "Ana", count: 3 })).toBe(
      "3 investors bought Ana’s plot twist.",
    );
    expect(copy("fooled", 2, { name: "Ana", count: 1 })).toBe(
      "Ana sold 1 very expensive surprise.",
    );
    expect(copy("fooled", 2, { name: "Ana", count: 2 })).toBe(
      "Ana sold 2 very expensive surprises.",
    );
    expect(copy("fooled", 0, { name: "Ana", count: 1 })).toBe(
      "Ana fooled 1 person!",
    );
  });
});
