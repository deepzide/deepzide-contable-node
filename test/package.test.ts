/** The package: one version everywhere, and nothing published that should not be. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { VERSION } from "../src/index.js";

const ROOT = new URL("../../", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("package.json", ROOT), "utf8")) as {
  version: string;
  dependencies?: Record<string, string>;
  files: string[];
};

test("the code's version is the package's", () => {
  assert.equal(VERSION, manifest.version);
});

test("the SDK has no runtime dependencies", () => {
  assert.deepEqual(manifest.dependencies ?? {}, {});
});

test("only the build, the notice and the changelog are published", () => {
  assert.deepEqual(manifest.files, ["dist", "NOTICE", "CHANGELOG.md"]);
});
