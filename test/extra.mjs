import { test } from "node:test";
import assert from "node:assert/strict";
import { Context } from "../runtime.js";
import { setupStream } from "../stream.js";

test("real waterfall passes through when disabled, yields during bursts, preserves finish and backpressure", async t => {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  let enabled = false, reads = 0, turns = 0;
  setupStream(ctx, key => enabled && key === "streamYield");
  const chunks = Array.from({ length: 32 }, (_, i) => ({ type: "text", i }));
  chunks.push({ type: "finish" });
  async function* produce() {
    for (const chunk of chunks) { reads++; yield chunk; }
  }
  const source = produce();
  const stream = () => ctx.waterfall("llm/stream", {}, () => source);
  assert.equal(stream(), source);
  enabled = true;
  setImmediate(() => turns++);
  for await (const chunk of stream()) {
    assert.equal(chunk, chunks[reads - 1]);
    if (reads === 1) { const deadline = performance.now() + 10; while (performance.now() < deadline) {} }
    if (reads === 17) assert.equal(turns, 1);
  }
  assert.equal(reads, chunks.length);
});

test("consumer return closes upstream and errors propagate", async t => {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  setupStream(ctx, () => true);
  let closed = 0;
  async function* source() { try { yield { type: "text" }; throw Error("upstream"); } finally { closed++; } }
  const open = () => ctx.waterfall("llm/stream", {}, source);
  for await (const chunk of open()) { assert.equal(chunk.type, "text"); break; }
  assert.equal(closed, 1);
  await assert.rejects(Array.fromAsync(open()), /upstream/);
  assert.equal(closed, 2);
});
