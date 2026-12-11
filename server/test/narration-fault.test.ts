import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createNarrator,
  parseNarrationFault,
  type NarrationRequest,
} from "../src/narration/narrator.js";

// G4: the recording must show the fallback with the model forced to time out
// or be unavailable, on purpose. NARRATION_FAULT does that without a provider.
const request: NarrationRequest = {
  kind: "round",
  facts: { insider: "Ana", direction: "UP" },
};
const signal = () => new AbortController().signal;
afterEach(() => vi.useRealTimers());

describe("forced narration faults", () => {
  it("timeout holds the request until the 2.5 s limit, then returns nothing, without calling the provider", async () => {
    vi.useFakeTimers();
    const transport = vi.fn<typeof fetch>();
    const narrator = createNarrator({ NARRATION_FAULT: "timeout" }, transport);
    let settled = false;
    const pending = narrator.generate(request, signal()).then((text) => {
      settled = true;
      return text;
    });
    await vi.advanceTimersByTimeAsync(2499);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toBeNull();
    expect(transport).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("unavailable returns nothing at once, without calling the provider", async () => {
    const transport = vi.fn<typeof fetch>();
    const narrator = createNarrator(
      { NARRATION_FAULT: "unavailable", OPENAI_API_KEY: "test" },
      transport,
    );
    expect(await narrator.generate(request, signal())).toBeNull();
    expect(transport).not.toHaveBeenCalled();
  });

  it("stays off when AI_MAX_CALLS=0 turns the narrator off", async () => {
    const narrator = createNarrator({
      NARRATION_FAULT: "unavailable",
      AI_MAX_CALLS: "0",
    });
    expect(await narrator.generate(request, signal())).toBeNull();
  });

  it("accepts only timeout or unavailable, and is off when unset", () => {
    expect(parseNarrationFault(undefined)).toBeUndefined();
    expect(parseNarrationFault(" ")).toBeUndefined();
    expect(parseNarrationFault("Timeout")).toBe("timeout");
    expect(parseNarrationFault("unavailable")).toBe("unavailable");
    expect(() => parseNarrationFault("slow")).toThrow(/NARRATION_FAULT/);
    expect(() => createNarrator({ NARRATION_FAULT: "slow" })).toThrow(
      /NARRATION_FAULT/,
    );
  });
});
