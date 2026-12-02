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

export function saveConfig(cwd: string, config: Config): boolean {
  return saveTo(pickWriteTarget(globalConfigPath(), projectConfigPath(cwd)), config);
}
