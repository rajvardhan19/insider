import { appendFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * How the server chooses the source of each reveal's news line.
 * - "ai": ask the model every reveal (template if it fails). The default.
 * - "alternate": odd rounds ask the model, even rounds show the template.
 *   Used for the blind AI-versus-template playtest comparison.
 * - "template": never ask the model.
 */
export type NarrationMode = "ai" | "alternate" | "template";
export const NARRATION_MODES: readonly NarrationMode[] = [
  "ai",
  "alternate",
  "template",
];

export type NarrationArm = "ai" | "template";

/** Why the reveal showed what it showed. */
export type NarrationOutcome =
  | "shown" // a valid model line reached players in time
  | "template_arm" // the A/B arm for this round is the template
  | "no_text" // provider returned nothing: no key, timeout, HTTP error, refusal
  | "invalid" // provider returned text that failed validation
  | "late" // the line arrived after it could be shown, or never arrived
  | "budget"; // the room's narration budget was used up

/**
 * One record per reveal (and one for the Closing Bell). It deliberately holds
 * no player names, chat, narration text, room codes, or tokens.
 */
export interface RevealTrace {
  v: 1;
  at: string;
  game: string;
  round: number;
  totalRounds: number;
  kind: "round" | "closing";
  arm: NarrationArm;
  source: "ai" | "template";
  outcome: NarrationOutcome;
  latencyMs: number | null;
  reactions: { tomato: number; laugh: number; shark: number };
  humans: number;
  bots: number;
}

export function armFor(
  mode: NarrationMode,
  round: number,
  kind: "round" | "closing",
): NarrationArm {
  if (mode === "template") return "template";
  if (mode === "alternate" && kind === "round" && round % 2 === 0)
    return "template";
  return "ai";
}

export function parseNarrationMode(value: string | undefined): NarrationMode {
  const mode = (value ?? "ai").trim().toLowerCase();
  if (!(NARRATION_MODES as readonly string[]).includes(mode))
    throw new Error("NARRATION_AB must be ai, alternate, or template.");
  return mode as NarrationMode;
}

/**
 * Appends each trace as one JSON line. The file is opened once at startup, so
 * a wrong path stops the server with a clear message instead of silently
 * losing a playtest's evidence (as happened on 2026-11-29). After startup a
 * write failure never affects play; it is reported once.
 */
export function jsonlTrace(path: string) {
  const file = resolve(path);
  try {
    appendFileSync(file, "");
  } catch {
    throw new Error(`NARRATION_TRACE_FILE is not writable: ${file}`);
  }
  let warned = false;
  const write = (record: RevealTrace) => {
    try {
      appendFileSync(file, `${JSON.stringify(record)}\n`);
    } catch {
      if (!warned) console.warn(JSON.stringify({ event: "trace_failed", file }));
      warned = true;
    }
  };
  return Object.assign(write, { file });
}
