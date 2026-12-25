// One selection owns its cache. No session text survives a selection.
export function memoText(read) {
  const texts = [];
  return index => texts[index] ??= read(index);
}

export function cardMatcher(live, count) {
  const paddedLive = `\n${live.trim()}\n`;
  let liveLines;
  let firstLines;
  const echoed = (text) => {
    const needle = text.replace(/\r\n/g, "\n").trim();
    if (!needle) return false;
    // Avoid a full substring scan per absent fragment on large cards.
    if (count >= 16 && live.length >= 32768) {
      firstLines ??= new Set(paddedLive.split("\n"));
      const end = needle.indexOf("\n");
      if (end < 0) return firstLines.has(needle);
      if (!firstLines.has(needle.slice(0, end))) return false;
    }
    return paddedLive.includes(`\n${needle}\n`);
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
