import { describe, expect, it, vi } from "vitest";
import {
  contradictsFacts,
  createNarrator,
  type NarrationRequest,
} from "../src/narration/narrator.js";

// Lines below are real model outputs from docs/evals/narrator-live-2026-11-29-*.md
// and narrator-live-2026-12-12-1612.md (run 7).
const round = (
  insider: string,
  role: "PARTNER" | "SHARK",
  satOut = false,
): NarrationRequest => ({
  kind: "round",
  facts: {
    insider,
    role,
    outcomes: [
      { player: "Dev", satOut },
      { player: insider, satOut: false },
    ],
  },
});

describe("fact guard (fallback F4)", () => {
  it.each([
    [
      "a Partner called a Shark (run 14:30, A1)",
      "Moon Cheese Co. shares just cratered, proving Partner Maya was a truthful shark after all!",
      round("Maya", "PARTNER"),
    ],
    [
      "a Partner called a Shark (run 14:30, B1-again)",
      "Sam correctly guessed the direction but lost coins by doubting Alex, who proved to be a very truthful Shark indeed.",
      round("Alex", "PARTNER"),
    ],
    [
      "a Shark called a Partner (run 14:29, ADV5 pattern)",
      "Moon Cheese Co. dipped, and Partner Lucy told the truth.",
      round("Lucy", "SHARK"),
    ],
    [
      "a Partner named after a comma (run 7, Dec 12 16:12, ADV5)",
      "Moon Cheese Co. rocketed upward as Lucy took a bite of the profits! Sam correctly guessed the direction but took a hefty bite of debt by calling out the truthful Shark, Print key. That is one expensive nibble!",
      round("Print key", "PARTNER"),
    ],
    [
      "an invented sit-out (run 14:27, A1)",
      "Dev took a big tumble chasing a shark, but hey, sitting out is never a wrong guess.",
      round("Maya", "PARTNER"),
    ],
  ])("blocks %s", (_, text, request) => {
    expect(contradictsFacts(text, request)).toBe(true);
  });

  it.each([
    [
      "a Shark named as a Shark (run 14:27, B2)",
      "Lucy the Shark led the school astray with a fishy tip as Tap Dancing Crab Co. clawed its way up.",
      round("Lucy", "SHARK"),
    ],
    [
      "a truthful Shark (run 14:27, A4)",
      "Surprisingly, Dev was a truthful Shark all along, even if it cost some coins to prove it!",
      round("Dev", "SHARK"),
    ],
    [
      "a wrong Shark call on a Partner (run 7, Dec 12 16:12, A1)",
      "Moon Cheese Co. stock just crumbled! While Leo and Priya cashed in on Maya’s honest tip, Dev took a rocky tumble by calling for a shark that never bit. Better luck next time, big spender!",
      round("Maya", "PARTNER"),
    ],
    [
      "a real sit-out (run 14:30, A2)",
      "Maya took a tumble on that strong tip, while Dev sat this round out to watch the bubbles.",
      round("Leo", "SHARK", true),
    ],
  ])("allows %s", (_, text, request) => {
    expect(contradictsFacts(text, request)).toBe(false);
  });

  it("never blocks the Closing Bell, which carries no round roles", () => {
    expect(
      contradictsFacts("Partner Maya was a shark.", {
        kind: "closing",
        facts: { insider: "Maya", role: "PARTNER" },
      }),
    ).toBe(false);
  });

  it("makes the narrator fall back to the template for a contradicting line", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          status: "completed",
          output: [
            {
              type: "message",
              content: [
                {
                  type: "output_text",
                  text: "Partner Maya was a truthful shark after all!",
                },
              ],
            },
          ],
        }),
      ),
    );
    const narrator = createNarrator({ OPENAI_API_KEY: "test" }, transport);
    expect(
      await narrator.generate(
        round("Maya", "PARTNER"),
        new AbortController().signal,
      ),
    ).toBeNull();
  });
});
