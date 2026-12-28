// The Station relay accepts 100 MiB per WebSocket message. Reserve framing space.
const PAGE = 4 * 1024 * 1024;
const LIMIT = 100 * 1024 * 1024 - 1024;
const bytes = value => Buffer.byteLength(JSON.stringify(value));
const oversized = () => { throw new Error("Session history exceeds the Station message limit"); };

// Work backwards over the original cut. Keep the newest complete message group
// even when it alone exceeds the soft target. Older entries remain pageable.
export function windowPage(page, target = PAGE, limit = Infinity) {
  const { records } = page;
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
            if (guard && bytes(frame) > LIMIT) oversized();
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
