import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// Use the running CLI’s service constructors and Remote protocol.
const anchor = process.env.DSH_INSTALL_DIR ? join(process.env.DSH_INSTALL_DIR, "package.json") : process.argv[1];
const runtime = createRequire(anchor);
export const hostVersion = runtime("@deepseek-ai/dsh/package.json").version;
export const resolveHost = name => pathToFileURL(runtime.resolve("@deepseek-ai/" + name)).href;
export const { Context } = await import(resolveHost("cordis"));
export const { default: Schema } = await import(resolveHost("schemastery"));
