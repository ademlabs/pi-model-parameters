import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  loadFromFiles,
  parseConfig,
  parseSettings,
  pickWriteTarget,
  saveTo,
  readConfigFile,
  loadSettingsFrom,
  saveSettingsTo,
  modelKey,
  type Config,
} from "../src/store.ts";
import { parseValue, stepValue, CURATED_PARAMS, EXTRA_PARAMS, getProfile } from "../src/profiles.ts";

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "mp-test-"));
}

function writeJson(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data));
}

test("modelKey", () => {
  assert.equal(modelKey("anthropic", "claude-opus-4-5"), "anthropic:claude-opus-4-5");
});

test("parseConfig accepts valid shape and rejects malformed input", () => {
  const good = parseConfig({
    "anthropic:opus": { params: { temperature: 0.7 }, presets: { code: { top_p: 0.9 } } },
  });
  assert.equal(good["anthropic:opus"].params.temperature, 0.7);
  assert.equal(good["anthropic:opus"].presets.code.top_p, 0.9);

  assert.deepEqual(parseConfig(null), {});
  assert.deepEqual(parseConfig([1, 2]), {});
  assert.deepEqual(parseConfig("nope"), {});
  assert.deepEqual(parseConfig({ "a:b": "scalar" }), {});
  assert.deepEqual(parseConfig({ "a:b": { params: "nope" } })["a:b"].params, {});
});

test("loadFromFiles: project entries win per model key, global-only keys survive", () => {
  const dir = tempDir();
  const g = path.join(dir, "global.json");
  const p = path.join(dir, "project.json");
  writeJson(g, { "prov:m1": { params: { temperature: 0.1 }, presets: {} }, "prov:m2": { params: { top_p: 0.5 }, presets: {} } });
  writeJson(p, { "prov:m1": { params: { temperature: 0.9 }, presets: { x: { seed: 1 } } } });

  const merged = loadFromFiles(g, p);
  assert.equal(merged["prov:m1"].params.temperature, 0.9, "project wins");
  assert.equal(merged["prov:m1"].presets.x.seed, 1, "project presets win");
  assert.equal(merged["prov:m2"].params.top_p, 0.5, "global-only key kept");
});

test("loadFromFiles tolerates missing/corrupt files", () => {
  const dir = tempDir();
  const g = path.join(dir, "missing.json");
  const p = path.join(dir, "bad.json");
  fs.writeFileSync(p, "{not json");
  assert.deepEqual(loadFromFiles(g, p), {});
  assert.deepEqual(readConfigFile(path.join(dir, "nope.json")), {});
});

test("pickWriteTarget: project file if it exists, else global", () => {
  const dir = tempDir();
  const g = path.join(dir, "global.json");
  const p = path.join(dir, "project.json");
  assert.equal(pickWriteTarget(g, p), g);
  fs.writeFileSync(p, "{}");
  assert.equal(pickWriteTarget(g, p), p);
});

test("saveTo round-trips and creates parent dirs", () => {
  const dir = tempDir();
  const file = path.join(dir, "nested", "model-params.json");
  const config: Config = { "prov:m": { params: { temperature: 0.2 }, presets: {} } };
  assert.equal(saveTo(file, config), true);
  const back = readConfigFile(file);
  assert.equal(back["prov:m"].params.temperature, 0.2);
});

test("parseSettings: boolean flag only", () => {
  assert.deepEqual(parseSettings({ applyPresetImmediately: true }), { applyPresetImmediately: true });
  assert.deepEqual(parseSettings({ applyPresetImmediately: false }), { applyPresetImmediately: false });
  assert.deepEqual(parseSettings({ applyPresetImmediately: "yes" }), {});
  assert.deepEqual(parseSettings({ debug: true }), { debug: true });
  assert.deepEqual(parseSettings({ debug: "yes" }), {});
  assert.deepEqual(parseSettings({ applyPresetImmediately: true, debug: false }), { applyPresetImmediately: true, debug: false });
  assert.deepEqual(parseSettings({ debugLogPath: "/tmp/x.log" }), { debugLogPath: "/tmp/x.log" });
  assert.deepEqual(parseSettings({ debugLogPath: "  " }), {});
  assert.deepEqual(parseSettings({ debugLogPath: 42 }), {});
  assert.deepEqual(parseSettings(null), {});
  assert.deepEqual(parseSettings([1, 2]), {});
});

test("parseConfig ignores the reserved settings key", () => {
  const parsed = parseConfig({
    settings: { applyPresetImmediately: true },
    "a:b": { params: { temperature: 0.5 }, presets: {} },
  });
  assert.deepEqual(parsed, { "a:b": { params: { temperature: 0.5 }, presets: {} } });
});

test("saveSettingsTo round-trips and preserves model entries", () => {
  const dir = tempDir();
  const file = path.join(dir, "model-params.json");
  writeJson(file, { "prov:m": { params: { temperature: 0.3 }, presets: {} } });
  assert.equal(saveSettingsTo(file, { applyPresetImmediately: true }), true);
  const back = readConfigFile(file);
  assert.equal(back["prov:m"].params.temperature, 0.3, "model entries preserved");
  assert.equal(loadSettingsFrom(file).applyPresetImmediately, true);
});

test("saveSettingsTo clears the settings key when empty", () => {
  const dir = tempDir();
  const file = path.join(dir, "model-params.json");
  writeJson(file, { settings: { applyPresetImmediately: true } });
  assert.equal(saveSettingsTo(file, {}), true);
  assert.deepEqual(loadSettingsFrom(file), {});
  assert.deepEqual(readConfigFile(file), {});
});

test("stepValue: stepping, clamping, integers, maxOverride", () => {
  const temp = getProfile("temperature")!;
  assert.equal(stepValue(undefined, 1, temp), 0.05, "unset starts at 0 + step");
  assert.equal(stepValue(0.1, 1, temp), 0.15);
  assert.equal(stepValue(1.98, 1, temp), 2, "clamped at max");
  assert.equal(stepValue(0, -1, temp), 0, "clamped at min");
  assert.equal(stepValue(0.3, -1, temp), 0.25, "no float drift");

  const topK = getProfile("top_k")!;
  assert.equal(stepValue(undefined, 1, topK), 1, "integer param");
  assert.equal(stepValue(1, -1, topK), 1, "clamped at min for integer");

  const maxTokens = getProfile("max_tokens")!;
  assert.equal(stepValue(4000, 1, maxTokens, 4096), 4096, "model maxTokens caps the range");
  assert.equal(stepValue(4000, -1, maxTokens), 3000);
});

test("parseValue: numbers, booleans, strings, empty", () => {
  assert.equal(parseValue("0.7"), 0.7);
  assert.equal(parseValue("true"), true);
  assert.equal(parseValue("false"), false);
  assert.equal(parseValue("  42  "), 42);
  assert.equal(parseValue("hello"), "hello");
  assert.equal(parseValue(""), "");
});

test("profiles: curated and extra lists are valid and non-overlapping", () => {
  const names = [...CURATED_PARAMS, ...EXTRA_PARAMS].map((p) => p.name);
  assert.equal(new Set(names).size, names.length, "no duplicate param names");
  for (const p of [...CURATED_PARAMS, ...EXTRA_PARAMS]) {
    assert.ok(p.step > 0 && p.min <= p.max, `${p.name} has sane range/step`);
  }
  assert.equal(getProfile("nope"), undefined);
});
