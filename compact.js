// One selection owns its cache. No session text survives a selection.
export function memoText(read) {
  const texts = [];
  return index => texts[index] ??= read(index);
}

export function cardMatcher(live, count) {
  const paddedLive = `\n${live.trim()}\n`;
  let liveLines;
  let firstLines;
  const echoCache = new Map();
  const echoed = (text) => {
    if (echoCache.has(text)) return echoCache.get(text);
    // Avoid a replacement allocation for the common already-normalized text.
    const needle = (text.includes("\r\n") ? text.replace(/\r\n/g, "\n") : text).trim();
    let result = false;
    if (!needle) result = false;
    // Avoid a full substring scan per absent fragment on large cards.
    else if (count >= 16 && live.length >= 32768) {
      firstLines ??= new Set(paddedLive.split("\n"));
      const end = needle.indexOf("\n");
      if (end < 0) result = firstLines.has(needle);
      // Every exact line must occur before the full boundary/adjacency scan.
      else if (!needle.split("\n").every(line => firstLines.has(line))) result = false;
      else result = paddedLive.includes(`\n${needle}\n`);
    }
    else result = paddedLive.includes(`\n${needle}\n`);
    echoCache.set(text, result);
    return result;
  };
  return {
    echoed,
    containsLine(line) {
      liveLines ??= new Set(live.split("\n").map((line) => line.trim()).filter(Boolean));
      return liveLines.has(line.trim());
    },
  };
}

// Callers supply the existing resolver, including provider policy and validation.
export function providerInputs(engine, provider) {
  return {
    get listed() { return engine.listedProviders(); },
    get layers() { return engine.providerLayers(); },
    get directory() { return engine.configurableProviders(provider); },
    get patchText() { return engine.profilePatchText(); },
    get launchURL() { return engine.accountLaunchURL(provider); },
    get catalog() { return engine.catalogProviders(); },
  };
}
