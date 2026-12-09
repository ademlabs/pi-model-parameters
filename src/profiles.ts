/**
 * Curated parameter list, per-param steps/ranges, and value helpers.
 * Add a row to CURATED_PARAMS or EXTRA_PARAMS to expose a new parameter.
 */

export interface ParamProfile {
  name: string;
  /** Human-readable label shown in the list; technical name stays in brackets. */
  label: string;
  min: number;
  max: number;
  step: number;
  /** Round results to whole numbers (e.g. top_k, seed). */
  integer?: boolean;
  /** Show a horizontal bar in the list (default true). False for unbounded params. */
  slider?: boolean;
}

/** Always shown in the /mp list, in this order. */
export const CURATED_PARAMS: ParamProfile[] = [
  { name: "temperature", label: "Temperature", min: 0, max: 2, step: 0.05 },
  { name: "top_p", label: "Top P", min: 0, max: 1, step: 0.05 },
  { name: "top_k", label: "Top K", min: 1, max: 1000, step: 1, integer: true, slider: false },
  { name: "min_p", label: "Min P", min: 0, max: 1, step: 0.05 },
];

/** Offered by the "+ Add param" row. */
export const EXTRA_PARAMS: ParamProfile[] = [
  { name: "max_tokens", label: "Max Tokens", min: 1, max: 128000, step: 1000, integer: true },
  { name: "repetition_penalty", label: "Repetition Penalty", min: 0.5, max: 2, step: 0.05 },
  { name: "presence_penalty", label: "Presence Penalty", min: -2, max: 2, step: 0.1 },
  { name: "frequency_penalty", label: "Frequency Penalty", min: -2, max: 2, step: 0.1 },
  { name: "seed", label: "Seed", min: 0, max: 2 ** 31 - 1, step: 1, integer: true, slider: false },
];

export function getProfile(name: string): ParamProfile | undefined {
  return [...CURATED_PARAMS, ...EXTRA_PARAMS].find((p) => p.name === name);
}

/** "Proper name (technical_name)" for known params; custom params shown as-is. */
export function displayName(name: string): string {
  const profile = getProfile(name);
  return profile ? `${profile.label} (${profile.name})` : name;
}

export type ParamValue = number | string | boolean;
export type ModelParams = Record<string, ParamValue>;

/** Parse a typed value: "true"/"false" → boolean, numeric strings → number, else string. */
export function parseValue(raw: string): ParamValue {
  const t = raw.trim();
  if (t === "true") return true;
  if (t === "false") return false;
  if (t !== "" && !Number.isNaN(Number(t))) return Number(t);
  return t;
}

export function formatValue(v: ParamValue | undefined): string {
  return v === undefined ? "—" : String(v);
}

/**
 * One left/right step (delta -1/+1) applied to a param value, clamped to the
 * profile range (or maxOverride). Unset values start from 0.
 */
export function stepValue(
  value: ParamValue | undefined,
  delta: 1 | -1,
  profile: ParamProfile,
  maxOverride?: number,
  stepOverride?: number,
): number {
  const base = typeof value === "number" ? value : 0;
  const max = maxOverride ?? profile.max;
  const step = stepOverride ?? profile.step;
  let next = base + delta * step;
  if (profile.integer) next = Math.round(next);
  next = Math.min(Math.max(next, profile.min), max);
  // Round float drift (0.1 + 0.2 = 0.30000000000000004) to 2 decimals.
  return Math.round(next * 100) / 100;
}
