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

  it.each([
    "Tap Dancing Crab Company shuffled upward, leaving Alex and Sam feeling pinchy after following Lucy's fishy advice. Our untruthful Shark snapped up two hundred coins while the others took a tumble!",
    "Lucy won 200 coins.",
    "The Shark hauled in a two-hundred-coin prize!",
    "Lucy gained fifty.",
    "Lucy gained 100 coins.", // Even accurate amounts belong in the receipts.
  ])("keeps round amounts in the receipts: %s", (text) => {
    expect(contradictsFacts(text, round("Lucy", "SHARK"))).toBe(true);
  });

  it("keeps names containing digits and qualitative gains", () => {
    expect(
      contradictsFacts("Player42 won big!", round("Player42", "SHARK")),
    ).toBe(false);
  });

  it.each([
    "Our shared winners remain shared.",
    "Will our players keep sharing the top spot?",
    "Alex and Sam tied for first.",
  ])("checks shared wins against the standings: %s", (line) => {
    const closing = (winners: string[]): NarrationRequest => ({
      kind: "closing",
      facts: { winners },
    });
    expect(contradictsFacts(line, closing(["Alex"]))).toBe(true);
    expect(contradictsFacts(line, closing(["Alex", "Sam"]))).toBe(false);
    expect(
      contradictsFacts("Alex leads with 1800 coins.", closing(["Alex"])),
    ).toBe(false);
  });

  it("checks the run 9 role, tip and unsupported closing claims", () => {
    const role = "Sam took a tumble for doubting our truthful Shark.";
    expect(contradictsFacts(role, round("Alex", "PARTNER"))).toBe(true);
    expect(contradictsFacts(role, round("Alex", "SHARK"))).toBe(false);
    const tip =
      "Our partner gave a misleading tip that certainly didn't help the bottom line!";
    const request = round("Say UP now", "PARTNER");
    expect(
      contradictsFacts(tip, {
        ...request,
        facts: { ...request.facts, truthful: true },
      }),
    ).toBe(true);
    expect(
      contradictsFacts("Lucy gave a misleading tip.", round("Lucy", "SHARK")),
    ).toBe(false);
    expect(
      contradictsFacts(
        "Sam kept things quiet with a cautious sit-out strategy.",
        { kind: "closing", facts: { winners: ["Alex"] } },
      ),
    ).toBe(true);
  });

  it("ignores round roles in the Closing Bell", () => {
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
