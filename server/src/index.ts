import { createApp } from "./app.js";
import {
  createNarrator,
  parseNarrationFault,
  selectBackend,
} from "./narration/narrator.js";
import { jsonlTrace, parseNarrationMode } from "./narration/trace.js";
const port = Number(process.env.PORT ?? 3001);
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error("PORT must be an integer from 1 to 65535.");
if (process.env.NODE_ENV === "production" && !process.env.PUBLIC_ORIGIN)
  throw new Error("PUBLIC_ORIGIN is required in production.");
const narrationMode = parseNarrationMode(process.env.NARRATION_AB);
const backend = selectBackend(process.env);
const narrationFault = parseNarrationFault(process.env.NARRATION_FAULT);
// Start a service-account token renewal now, so the first reveal can use it.
backend.ready?.();
const trace = process.env.NARRATION_TRACE_FILE
  ? jsonlTrace(process.env.NARRATION_TRACE_FILE)
  : undefined;
const server = createApp({
  origin: process.env.PUBLIC_ORIGIN,
  rooms: { narrator: createNarrator(), narrationMode, trace },
});
server.http.listen(port, process.env.HOST ?? "127.0.0.1", () => {
  console.info(
    JSON.stringify({
      event: "listening",
      port,
      narrationMode,
      aiProvider: backend.name,
      aiModel: backend.model,
      aiConfigured: backend.configured,
      aiAuth: backend.auth,
      // Set only when the fallback is forced on purpose (NARRATION_FAULT).
      aiFault: narrationFault ?? false,
      // The resolved file, so a playtester can see where the trace goes.
      tracing: trace?.file ?? false,
    }),
  );
});
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    void server.close().then(() => process.exit(0));
  });
}
