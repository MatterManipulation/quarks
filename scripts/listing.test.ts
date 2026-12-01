import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { officialList, Refused } from "./listing.ts";

const pin = {
  url: "https://github.com/MatterManipulation/quark-draw.git",
  commit: "a".repeat(40),
  tree: "b".repeat(40),
  kit: "2026.11.21.22",
};

test("reads the official list's pins, each a repository of Matter's", () => {
  assert.deepEqual(officialList(JSON.stringify({ name: "Matter", quarks: [pin] })), {
    name: "Matter",
    pins: [{ ...pin, repository: "quark-draw" }],
  });
});

test("refuses a list naming a repository twice, or of another version", () => {
  assert.throws(
    () => officialList(JSON.stringify({ name: "Matter", quarks: [pin, pin] })),
    Refused,
  );
  assert.throws(
    () => officialList(JSON.stringify({ name: "Matter", version: 2, quarks: [] })),
    Refused,
  );
});

test("this repository's own list is pinned whole", () => {
  const list = officialList(readFileSync(new URL("../marketplace.json", import.meta.url), "utf8"));
  assert.ok(list.pins.length > 0);
});

test("one repository in another letter case is refused as listed a second time", () => {
  const shouted = { ...pin, url: "https://github.com/MatterManipulation/Quark-Draw.git" };
  assert.throws(
    () => officialList(JSON.stringify({ name: "Matter", quarks: [pin, shouted] })),
    /a second time/,
  );
});
