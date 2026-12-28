import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const require = createRequire(join(process.env.DSH_INSTALL_DIR,"package.json"));
const host = name => import(pathToFileURL(require.resolve("@deepseek-ai/"+name)).href);
const {Context} = await host("cordis");
const {JsonlSessionPersistence} = await host("dsh-session-persistence-jsonl");
const {PersistedSessionDataService} = await host("dsh-session-data-persisted");
const {Session} = await host("dsh-session-store");
const [phase, root, compression, plugin] = process.argv.slice(2);
const ctx = new Context();
const db = new JsonlSessionPersistence(ctx,{root,compression});
const data = new PersistedSessionDataService(ctx);
const {createUserMessage}=await host("dsh-llm");
const append = (session,text) => session.append("user/message",createUserMessage({source:{kind:"user"},content:[{type:"text",text}]}),{surfaceOp:"append"});
const messages = log => log.snapshotEvents().filter(e=>e.type==="user/message").map(e=>e.data.content[0].text);
const expected = Array.from({length:520},(_,i)=>`记录 ${i}`);
const open = id => data.open(id,{mode:"write"});
try {
  if (phase === "write") {
    const {Config,apply} = await import(plugin);
    const parent = await data.create("parent",{cwd:root});
    const session = Session.fromData(parent,{mode:"create"});
    for (const text of expected) append(session,text);
    await parent.flush();
    const commands = {async forkSession(id,plan){
      const {cut}=await plan({cursor:parent.seq-1});
      return parent.fork("child",{at:cut.seq});
    }};
    const original=commands.forkSession;
    ctx.provide("sessionController",{commands});
    const flags=Object.fromEntries(Object.keys(Config({})).map(k=>[k,true]));
    const fiber=ctx.plugin({name:"audit-fix",Config,apply},flags);
    await fiber.await();await new Promise(r=>setImmediate(r));
    assert.notEqual(commands.forkSession,original);
    assert.notEqual(db.materialize,JsonlSessionPersistence.prototype.materialize);
    const child = await commands.forkSession("parent",()=>({cut:{kind:"exact",seq:499}}));
    await fiber.dispose();
    assert.equal(ctx.get("ghostPerformanceFix"),undefined);
    assert.equal(commands.forkSession,original);
    for (const key of ["stat","list","materialize"]) assert.equal(db[key],JsonlSessionPersistence.prototype[key]);
    assert.equal(db.listLimit.concurrency,3);
    const continued=Session.fromData(child,{mode:"create"});
    append(continued,"after-unload");await child.flush();await child.close();await parent.close();
  } else {
    assert.equal(plugin,undefined);assert.equal(ctx.get("ghostPerformanceFix"),undefined);
    const parent=await data.open("parent",{mode:"read"});
    assert.deepEqual(messages(parent),expected);await parent.close();
    const child=await open("child");
    assert.equal(child.inheritedEventCount,500);
    const session=Session.fromData(child,{mode:"restore"});
    const prefix=[...expected.slice(0,500),"after-unload"];
    if (phase === "resume") {
      assert.deepEqual(messages(child),prefix);
      append(session,"after-restart");await child.flush();
      const grand=await child.fork("grand",{at:child.seq-1});await grand.close();
    } else {
      const grand=await data.open("grand",{mode:"read"});
      assert.deepEqual(messages(grand),[...prefix,"after-restart"]);
      assert.deepEqual(messages(child),messages(grand));await grand.close();
    }
    await child.close();
  }
} finally { await ctx.fiber.dispose(); }
