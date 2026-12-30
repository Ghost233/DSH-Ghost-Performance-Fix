import test from "node:test";
import assert from "node:assert/strict";
import { Context } from "../runtime.js";
import { setupHistory, windowPage } from "../history.js";
const bytes = x => Buffer.byteLength(JSON.stringify(x));
const message = (seq, text = "中") => ({ type: "event", event: { seq, type: "assistant/message", surfaceOp: "append", text } });
const snapshot = records => ({ type: "snapshot", header: {}, records, cursor: records.at(-1).event.seq, hasMore: false, projections: { asOfSeq: 8 }, assistantStream: {revision: 3} });

test("small wire pages skip serialization, custom encodings and escapes keep exact limits", t => {
  assert.throws(() => windowPage(null), TypeError);
  assert.throws(() => windowPage({}), TypeError);
  const frame = snapshot([message(0, "中文🙂".repeat(500))]);
  const stringify = t.mock.method(JSON, "stringify");
  assert.equal(windowPage(frame), frame);
  assert.equal(stringify.mock.callCount(), 0);
  frame.records[0].event.text = "\u0000\n\"\ud800".repeat(50);
  assert.throws(() => windowPage(frame, Infinity, bytes(frame) - 1), /limit/);
  frame.records[0].event.text = { toJSON: () => "x".repeat(50000) };
  assert.throws(() => windowPage(frame, Infinity, 4096), /limit/);
});

test("UTF-8 budgets preserve the full append source group, cursor and projection", () => {
  const records = [message(5, "中".repeat(100)), { type: "event", event: { type: "tool/result", seq: 6 } }, message(7), message(8)];
  records[2].event.sourceEventSeqs = [6];
  const f = snapshot(records);
  assert.equal(windowPage(f, bytes(f)), f);
  const small = windowPage(f, bytes(f) - 100);
  assert.deepEqual(small.records, records.slice(1));
  assert.equal(small.projections, f.projections); assert.equal(small.assistantStream, f.assistantStream);
  assert.equal(small.cursor, 8); assert.equal(small.hasMore, true);
  assert.equal(f.records.length, 4); assert.equal(f.hasMore, false);
  assert.deepEqual(windowPage(snapshot(records.slice(0,3)), 1).records, records.slice(1,3));
});

test("hard limit isolates an indivisible group, never drops the tail", () => {
  const f = snapshot([message(0, "超".repeat(1000))]);
  assert.equal(windowPage(f, 10), f);
  assert.throws(() => windowPage(f, 10, 200), /limit/);
  assert.throws(() => windowPage({...f, records: []}, 10, 50), /limit/);
  assert.equal(windowPage(f, 10, bytes(f)), f);
});

test("Cordis attach, independent paging, unchanged repair, incremental delivery and teardown", async t => {
  const ctx = new Context(); t.after(() => ctx.fiber.dispose());
  const enabled = new Set(); const status = setupHistory(ctx, k => enabled.has(k));
  assert.equal(status("historyOpen"), null);
  const f = snapshot([message(7, "中".repeat(1500000)),message(8)]), delta = message(9);
  let closed = 0;
  const web = {async *follow(){try {yield f;yield delta;} finally {closed++;}}};
  const history = {async events(){return f;}};
  const follow = web.follow, events = history.events;
  ctx.provide("sessionController", {webController:web,historyController:history});
  await new Promise(r=>setImmediate(r));
  const q = {assistantStream:true,turnWindow:{minMessages:50,minTurns:2}}, older = {...q,beforeSeq:9};
  assert.equal(status("historyOpen"),false);
  assert.equal((await Array.fromAsync(web.follow(q)))[0],f);
  enabled.add("historyOpen");
  assert.equal(status("historyOpen"),true);
  const [head,item] = await Array.fromAsync(web.follow(q));
  assert.equal(head.records.length,1); assert.equal(item,delta);
  assert.equal(await history.events(older),f);
  enabled.clear();enabled.add("historyOlder");
  assert.equal((await history.events(older)).records.length,1);
  assert.equal(await history.events(q),f);
  assert.equal((await Array.fromAsync(web.follow(q)))[0],f);
  enabled.add("historyGuard");
  for await (const frame of web.follow(q)) {assert.equal(frame,f);break;}
  assert.equal(closed,4);
  await ctx.fiber.dispose();
  assert.equal(web.follow,follow);assert.equal(history.events,events);assert.equal(status("historyGuard"),null);
});

test("read-only history controller stays native",async t=>{
  const ctx=new Context();t.after(()=>ctx.fiber.dispose());
  const history=Object.freeze({async events(){return 42}});
  ctx.provide("sessionController",{historyController:history});
  const status=setupHistory(ctx,()=>true);await new Promise(r=>setImmediate(r));
  assert.equal(status("historyOlder"),null);assert.equal(await history.events(),42);
});

test("later wrapper keeps its own method but cannot keep Fix paging after disposal", async () => {
  const ctx = new Context();
  const frame = snapshot([message(7,"中".repeat(1500000)),message(8)]);
  const history = {async events(){return frame}};
  ctx.provide("sessionController",{historyController:history});
  setupHistory(ctx,()=>true);await new Promise(r=>setImmediate(r));
  const retained=history.events;
  const later=history.events=(...args)=>retained(...args);
  const request={beforeSeq:9,turnWindow:{minMessages:50,minTurns:2}};
  assert.equal((await later(request)).records.length,1);
  await ctx.fiber.dispose();assert.equal(history.events,later);
  assert.equal((await later(request)).records.length,2);
});
test("guard skips serialization for small live frames and falls back for complex frames", async t => {
  const ctx = new Context(); t.after(() => ctx.fiber.dispose());
  const web = {async *follow(request) { yield request.frame; }};
  setupHistory(ctx, key => key === "historyGuard");
  ctx.provide("sessionController", {webController:web}); await new Promise(r => setImmediate(r));
  const open = frame => Array.fromAsync(web.follow({assistantStream:true,frame}));
  const small = {type:"delta", data:"小帧"}, complex = {type:"delta", data:Array(5000).fill(1)};
  const stringify = t.mock.method(JSON, "stringify");
  for (const frame of [small, complex]) assert.equal((await open(frame))[0], frame);
  const inputs = stringify.mock.calls.map(call => call.arguments[0]);
  assert.ok(!inputs.includes(small) && inputs.includes(complex));
});

test("oversized live item ends just its own subscription and releases upstream", async () => {
  const ctx = new Context();
  let closed = 0;
  const web = {async *follow(q) {try {yield q.value;} finally {closed++;}}};
  try {
    setupHistory(ctx, key => key === "historyGuard");
    ctx.provide("sessionController", {webController:web});
    await new Promise(r => setImmediate(r));
    const open = value => Array.fromAsync(web.follow({assistantStream:true,value}));
    const other = open(message(1));
    await assert.rejects(open(message(2, "x".repeat(100 * 1024 * 1024))), /message limit/);
    assert.deepEqual(await other,[message(1)]); assert.equal(closed,2);
  } finally { await ctx.fiber.dispose(); }
});
