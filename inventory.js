import { Worker } from "node:worker_threads";
import { resolveHost } from "./runtime.js";
const { PluginInventoryGateway, readPluginInventory } = await import(resolveHost("dsh-host-plugin-inventory"));

class MetadataReader {
  pending = new Map();
  serial = 0;

  read(keys) {
    clearTimeout(this.idle);
    if (!this.worker) {
      const worker = this.worker = new Worker(new URL("./worker.js", import.meta.url), {
        workerData: { boot: resolveHost("dsh-app-boot") }, execArgv: [],
      });
      worker.on("message", ({ id, results }) => {
        const task = this.pending.get(id);
        if (!task || worker !== this.worker) return;
        this.pending.delete(id);
        clearTimeout(task.timer);
        task.resolve(results);
        if (!this.pending.size) this.idle = setTimeout(() => this.close(worker), 30000).unref();
      });
      worker.on("error", error => this.close(worker, error));
      worker.on("exit", () => this.close(worker));
    }
    const worker = this.worker;
    const id = ++this.serial;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.close(worker, new Error("Inventory worker timeout")), 10000);
      this.pending.set(id, { resolve, reject, timer });
      try { worker.postMessage({ id, keys }); }
      catch (error) { this.close(worker, error); }
    });
  }

  close(worker = this.worker, error = new Error("Inventory worker stopped")) {
    if (!worker || worker !== this.worker) return;
    clearTimeout(this.idle);
    this.worker = undefined;
    for (const task of this.pending.values()) {
      clearTimeout(task.timer);
      task.reject(error);
    }
    this.pending.clear();
    return worker.terminate();
  }
}

export default class BackgroundInventory extends PluginInventoryGateway {
  constructor(ctx) {
    super(ctx);
    this.reader = new MetadataReader();
    ctx.effect(() => () => { this.closed = true; return this.reader.close(); });
  }

  async list() {
    if (!this.ctx.get("ghostPerformanceFix")?.enabled("inventory") || !this.ctx.get("pluginPackages")) return super.list();
    // The official projection still owns all runtime state and diagnostics.
    // Numeric placeholders live only inside this call, never on the wire.
    const keys = [], indexes = new Map();
    const snapshot = await readPluginInventory(this.ctx, (name, base) => {
      const key = JSON.stringify([name, base]);
      if (!indexes.has(key)) indexes.set(key, keys.push([name, base]) - 1);
      return indexes.get(key);
    });
    if (!keys.length) return snapshot;
    if (this.closed) throw new Error("Inventory disposed");
    let values;
    try { values = await this.reader.read(keys); }
    catch (error) {
      if (this.closed) throw error;
      this.ctx.logger?.warn?.("Inventory worker unavailable, using native inventory");
      return super.list();
    }
    const attach = row => {
      if (typeof row.meta !== "number") return;
      const value = values[row.meta];
      if (value === undefined) delete row.meta;
      else row.meta = value;
    };
    snapshot.entries.forEach(attach);
    for (const preset of snapshot.agentPresets ?? []) preset.rows.forEach(attach);
    return snapshot;
  }
}
