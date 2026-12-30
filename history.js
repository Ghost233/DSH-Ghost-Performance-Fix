// The Station relay accepts 100 MiB per WebSocket message. Reserve framing space.
const PAGE = 4 * 1024 * 1024;
const LIMIT = 100 * 1024 * 1024 - 1024;
const bytes = value => Buffer.byteLength(JSON.stringify(value));
const oversized = () => { throw new Error("Session history exceeds the Station message limit"); };

// Plain wire data only. A JSON string costs at most six bytes per UTF-16
// code unit (escape), plus quotes. Uncertain or large pages use exact sizing.
function fitsPage(value, limit) {
  let remaining = 4096;
  function visit(item, depth) {
    if (--remaining < 0 || depth > 24) return false;
    if (typeof item === "string") limit -= 2 + 6 * item.length;
    else if (typeof item === "number") limit -= 25;
    else if (item == null || typeof item === "boolean") limit -= 5;
    else {
      if (typeof item !== "object" || "toJSON" in item) return false;
      limit -= 2;
      if (Array.isArray(item)) {
        if (item.length > remaining) return false;
        limit -= item.length;
        for (let i = 0; i < item.length; i++) {
          if (!visit(item[i], depth + 1)) return false;
        }
      } else {
        const proto = Object.getPrototypeOf(item);
        if (proto !== Object.prototype && proto !== null) return false;
        for (const key in item) {
          if (!Object.hasOwn(item, key)) continue;
          limit -= 4 + 6 * key.length;
          if (!visit(item[key], depth + 1)) return false;
        }
      }
    }
    return limit >= 0;
  }
  return visit(value, 0);
}

// Work backwards over the original cut. Keep the newest complete message group
// even when it alone exceeds the soft target. Older entries remain pageable.
export function windowPage(page, target = PAGE, limit = Infinity) {
  const { records } = page;
  if (Array.isArray(records) && fitsPage(page, Math.min(target, limit))) return page;
  let size = bytes({ ...page, records: [] });
  const first = records[0]?.event?.seq;
  let cut, group;
  for (let i = records.length - 1; i >= 0; i--) {
    const record = records[i], event = record.event;
    size += bytes(record) + Number(i < records.length - 1);
    if (size > target && cut !== undefined) return { ...page, records: records.slice(cut), hasMore: true };
    if (size > limit) oversized();
    // Mirror native paginate: an append and its source events form one unit.
    if (event?.surfaceOp === "append" && (event.type === "user/message" || event.type === "assistant/message")) {
      group = Math.min(group ?? event.seq, event.seq);
      for (const seq of event.sourceEventSeqs ?? []) group = Math.min(group, seq);
    }
    if (group !== undefined && event?.seq === group && event.seq === first + i) {
      cut = i;
      group = undefined;
    }
  }
  if (size > limit) oversized();
  return page;
}

export function setupHistory(ctx, enabled) {
  const active = new Map();
  ctx.inject(["sessionController"], host => {
    const controller = host.get("sessionController");
    function install(target, key, wrap, flags) {
      if (typeof target?.[key] !== "function") return;
      host.effect(() => {
        const descriptor = Object.getOwnPropertyDescriptor(target, key);
        const original = target[key];
        // A later plugin can retain our function even after it takes over the slot.
        let dispatch = wrap(original);
        function wrapped(...args) { return dispatch.apply(this, args); }
        if (descriptor && !descriptor.writable) return;
        try { if (!Reflect.set(target, key, wrapped)) return; } catch { return; }
        const attached = () => target[key] === wrapped;
        for (const flag of flags) active.set(flag, attached);
        return () => {
          dispatch = original;
          for (const flag of flags) if (active.get(flag) === attached) active.delete(flag);
          if (!attached()) return;
          if (descriptor) Object.defineProperty(target, key, descriptor);
          else delete target[key];
        };
      });
    }
    install(controller.webController, "follow", original => function (request, signal) {
      const source = original.call(this, request, signal);
      if (!request.assistantStream || (!enabled("historyOpen") && !enabled("historyGuard"))) return source;
      return (async function* () {
        for await (const frame of source) {
          const guard = enabled("historyGuard");
          if (frame.type === "snapshot" && request.turnWindow && enabled("historyOpen")) {
            yield windowPage(frame, PAGE, guard ? LIMIT : Infinity);
          } else {
            if (guard && !fitsPage(frame, LIMIT) && bytes(frame) > LIMIT) oversized();
            yield frame;
          }
        }
      })();
    }, ["historyOpen", "historyGuard"]);
    install(controller.historyController, "events", original => function (request, signal) {
      const page = original.call(this, request, signal);
      if (request.beforeSeq === undefined || !request.turnWindow || !enabled("historyOlder")) return page;
      return page.then(value => windowPage(value));
    }, ["historyOlder"]);
  });
  return key => active.get(key)?.() ? enabled(key) : null;
}
