import { setImmediate as yieldTurn } from "node:timers/promises";

// The adapter owns wire decoding. Bound bursts of already decoded events without
// buffering, modifying chunks, or racing the adapter’s cancellation handling.
export async function* fairStream(source, signal) {
  let start = performance.now(), count = 0;
  for await (const chunk of source) {
    yield chunk;
    if (chunk.type === "finish" || signal?.aborted || ++count < 16) continue;
    count = 0;
    if (performance.now() - start < 8) continue;
    await yieldTurn();
    start = performance.now();
  }
}

export function setupStream(ctx, enabled) {
  ctx.on("llm/stream", (options, next) => {
    const source = next();
    return enabled("streamYield") ? fairStream(source, options.signal) : source;
  }, { global: true });
}
