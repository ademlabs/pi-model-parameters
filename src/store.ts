/**
 * Persistent config: global ~/.pi/agent/model-params.json with an optional
 * project-local .pi/model-params.json override (project wins per model key).
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelParams } from "./profiles.ts";

export interface ModelConfig {
  params: ModelParams;
  presets: Record<string, ModelParams>;
}

/** Keyed by "provider:modelId". */
export type Config = Record<string, ModelConfig>;

/** Global-only settings, stored under the reserved "settings" key. */
export type StatusDisplay = "names" | "icons" | "short" | "icons+short";

export interface Settings {
  applyPresetImmediately?: boolean;
  debug?: boolean;
  debugLogPath?: string;
  statusDisplay?: StatusDisplay;
}

export const SETTINGS_KEY = "settings";

export function parseSettings(raw: unknown): Settings {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const r = raw as Record<string, unknown>;
  const out: Settings = {};
  if (typeof r.applyPresetImmediately === "boolean") out.applyPresetImmediately = r.applyPresetImmediately;
  if (typeof r.debug === "boolean") out.debug = r.debug;
  if (typeof r.debugLogPath === "string" && r.debugLogPath.trim()) out.debugLogPath = r.debugLogPath.trim();
  if (r.statusDisplay === "names" || r.statusDisplay === "icons" || r.statusDisplay === "short" || r.statusDisplay === "icons+short") out.statusDisplay = r.statusDisplay;
  return out;
}

function readRawJson(file: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function modelKey(provider: string, modelId: string): string {
  return `${provider}:${modelId}`;
}

export function globalConfigPath(): string {
  return path.join(os.homedir(), ".pi", "agent", "model-params.json");
}

export function projectConfigPath(cwd: string): string {
  return path.join(cwd, ".pi", "model-params.json");
}

/** Parse a raw JSON value into a Config; anything malformed becomes {}. */
export function parseConfig(data: unknown): Config {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return {};
  const out: Config = {};
  for (const [key, raw] of Object.entries(data as Record<string, unknown>)) {
    if (key === SETTINGS_KEY) continue;
    if (typeof raw !== "object" || raw === null) continue;
    const entry = raw as { params?: unknown; presets?: unknown };
    out[key] = {
      params: isRecord(entry.params) ? (entry.params as ModelParams) : {},
      presets: isRecord(entry.presets) ? (entry.presets as Record<string, ModelParams>) : {},
    };
  }
  return out;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Read one config file; missing/corrupt files yield {}. */
export function readConfigFile(file: string): Config {
  try {
    return parseConfig(JSON.parse(fs.readFileSync(file, "utf8")) as unknown);
  } catch {
    return {};
  }
}

/** Global config with project entries winning per model key. */
export function loadFromFiles(globalFile: string, projectFile: string): Config {
  const merged = readConfigFile(globalFile);
  for (const [key, value] of Object.entries(readConfigFile(projectFile))) merged[key] = value;
  return merged;
}

/** Project file if it exists, else global — where new saves go. */
export function pickWriteTarget(globalFile: string, projectFile: string): string {
  return fs.existsSync(projectFile) ? projectFile : globalFile;
}

export function saveTo(file: string, config: Config): boolean {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(config, null, 2) + "\n");
    return true;
  } catch {
    return false;
  }
}

export function loadConfig(cwd: string): Config {
  return loadFromFiles(globalConfigPath(), projectConfigPath(cwd));
}

export function loadSettings(): Settings {
  return loadSettingsFrom(globalConfigPath());
}

export function loadSettingsFrom(file: string): Settings {
  return parseSettings(readRawJson(file)[SETTINGS_KEY]);
}

export function saveSettingsTo(file: string, settings: Settings): boolean {
  try {
    const raw = readRawJson(file);
    const next: Record<string, unknown> = { ...raw };
    if (Object.keys(settings).length > 0) next[SETTINGS_KEY] = settings;
    else delete next[SETTINGS_KEY];
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(next, null, 2) + "\n");
    return true;
  } catch {
    return false;
  }
}

export function saveConfig(cwd: string, config: Config, settings?: Settings): boolean {
  const modelsOk = saveTo(pickWriteTarget(globalConfigPath(), projectConfigPath(cwd)), config);
  if (settings === undefined) return modelsOk;
  return modelsOk && saveSettingsTo(globalConfigPath(), settings);
}
