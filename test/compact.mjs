import { test } from "node:test";
import assert from "node:assert/strict";
import { cardMatcher, memoText, providerInputs } from "../compact.js";

test("card indexes retain exact boundaries, CRLF and separate assistant trim rules", () => {
  for (const scale of [2, 40000]) {
    const live = ["  alpha", "  padded  ", "second", "中文", "x".repeat(scale), "end   "].join("\n");
    const matcher = cardMatcher(live, 30);
    for (const value of ["alpha", "padded", "second", "  padded  ", "中文", "second\r\n中文", "second\nend", "end", "", " ", "x"]) {
      const expected = Boolean(value.trim()) && `\n${live.trim()}\n`.includes(`\n${value.replace(/\r\n/g, "\n").trim()}\n`);
      assert.equal(matcher.echoed(value), expected);
    }
    assert.equal(matcher.containsLine("padded"), true);
  }
});

test("event text reuse is limited to one selection", () => {
  let count = 0;
  const read = memoText(() => { count++; return ""; });
  read(0); read(0); read(1);
  assert.equal(count,2);
  assert.equal(memoText(() => "changed")(0),"changed");
});

test("cached multiline matches retain exact line and adjacency semantics", () => {
  for (const scale of [200, 40000]) {
    const live = ["alpha", "  padded  ", "", "tail", "x".repeat(scale), "end"].join("\n");
    const matcher = cardMatcher(live, 20);
    for (const value of ["alpha", "alpha\n  padded  ", "alpha\npadded", "alpha\n\ntail", "alpha\ntail",
      "tail\nend", "end\nalpha", "x".repeat(scale) + "\nend", "alpha\n  padded  \nmissing", "", " "]) {
      const expected = Boolean(value.trim()) && `\n${live.trim()}\n`.includes(`\n${value.replace(/\r\n/g, "\n").trim()}\n`);
      assert.equal(matcher.echoed(value), expected, JSON.stringify(value.slice(0, 30)));
      assert.equal(matcher.echoed(value), expected, "repeated cached lookup");
    }
  }
});

test("provider sources are read lazily without a cross-request cache", () => {
  let reads = 0;
  const input = providerInputs({ providerLayers: () => ++reads, listedProviders: () => [] },"example");
  assert.deepEqual(input.listed,[]); assert.equal(reads,0);
  assert.equal(input.layers,1); assert.equal(input.layers,2);
});
