import { parentPort, workerData } from "node:worker_threads";
const { readPluginMeta } = await import(workerData.boot);

parentPort.on("message", ({ id, keys }) => {
  const results = keys.map(([name, base]) => readPluginMeta(name, base));
  parentPort.postMessage({ id, results });
});
