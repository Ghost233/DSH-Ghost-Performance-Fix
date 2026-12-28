import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

import { resolveHost } from "../runtime.js";
const {loadOverlayPatches,composeEntries}=await import(resolveHost("dsh-app-boot"));
for (const codec of ["none","zstd"]) test(`native restart, append and re-fork after Fix disposal (${codec})`,async t=>{
  const root=await mkdtemp(join(tmpdir(),"fix-removal-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const driver=join(root,"native.mjs");
  await copyFile(new URL("./fixtures/restart.mjs",import.meta.url),driver);
  for (const phase of ["write","resume","verify"]) {
    const args=[driver,phase,root,codec];
    if (phase==="write") args.push(new URL("../index.js",import.meta.url).href);
    execFileSync(process.execPath,args,{cwd:root,env:{...process.env,DSH_HOME:root,NODE_OPTIONS:""},stdio:"pipe",timeout:30000});
  }
});

test("removing the overlay restores native providers and keeps the independent search preference",()=>{
  const layers=["base","web-app","timeline","experimental-terminal-bundle"].map(name=>
    loadOverlayPatches("dsh",join(process.env.DSH_INSTALL_DIR,"..","dsh-"+name,"cordis.patch.yml")));
  const fix=loadOverlayPatches("dsh",join(import.meta.dirname,"..","cordis.patch.yml"));
  const off={id:"session-search-sqlite",disabled:true};
  const residual={id:"ghost-performance-fix",name:"dsh-ghost-performance-fix",config:{memoryBudget:true}};
  const original=composeEntries([...layers,[off]]);
  const withFix=composeEntries([...layers,fix,[residual,off]]);
  assert.deepEqual(withFix.filter(x=>x.id!=="ghost-performance-fix"),original);
  const warnings=[];const restored=composeEntries([...layers,[residual,off]],msg=>warnings.push(msg));
  assert.deepEqual(restored,original);
  assert.ok(warnings.some(w=>w.includes("ghost-performance-fix")));
  assert.equal(restored.find(x=>x.id==="session-search-sqlite").disabled,true);
});
