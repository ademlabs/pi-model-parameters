/**
 * The /mp overlay: a parameter list with ↑/↓ selection, ←/→ stepping,
 * Enter to edit the value in place, p for presets, q to save & close, Esc to close without saving.
 *
 * Rendered as a rounded-light modal frame (border + title pill + bottom
 * divider), obeying the active theme's colors.
 */
import {
  Key,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
  type TUI,
} from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  CURATED_PARAMS,
  EXTRA_PARAMS,
  displayName,
  formatValue,
  getProfile,
  parseValue,
  stepValue,
  type ModelParams,
  type ParamProfile,
  type ParamValue,
} from "./profiles.ts";
import type { Settings, StatusDisplay } from "./store.ts";

const ADD_ROW = "+ Add param";
const CUSTOM_ROW = "[custom]";

export interface ParamEditorOptions {
  theme: Theme;
  /** Terminal access for responsive modal height (optional). */
  tui?: TUI;
  modelLabel: string;
  /** Param names to show; the editor appends to it when the user adds params. */
  rows: string[];
  /** Working copy — mutated in place by every key. */
  params: ModelParams;
  /** Presets for this model — mutated in place (apply/save/delete). */
  presets: Record<string, ModelParams>;
  /** Caps max_tokens stepping when known. */
  modelMaxTokens?: number;
  /** Provider-defined default sampling params for the active model. */
  modelDefaults?: Record<string, unknown>;
  /** Working copy — mutated in place by the settings toggle. */
  settings: Settings;
  /** Read-only presets picker: opens on the presets screen, only select & apply. */
  presetsOnly?: boolean;
  /** Called on q (save & close) with the final draft and presets. */
  onSave: (params: ModelParams, presets: Record<string, ModelParams>) => void;
  /** Called on close. `saved` is false for Esc (close without saving). */
  onClose: (saved: boolean) => void;
}

type Mode = "list" | "edit" | "add" | "presets" | "preset-name" | "custom-name" | "custom-value" | "confirm" | "settings-path" | "status-display";
type Tab = "params" | "settings";

interface InlineEdit {
  buffer: string;
  cursor: number;
}

interface KeyHint {
  key: string;
  label: string;
}

const FRAME_CHROME = 4; // top/bottom border + 2× paddingY
const PREFERRED_INNER_ROWS = 20;
const MIN_INNER_ROWS = 14;

export class ParamEditor {
  readonly capturesViewportInput = true;

  private readonly theme: Theme;
  private readonly tui?: TUI;
  private readonly modelLabel: string;
  private readonly rows: string[];
  private readonly params: ModelParams;
  private readonly presets: Record<string, ModelParams>;
  private readonly modelMaxTokens?: number;
  private readonly modelDefaults?: Record<string, unknown>;
  private readonly settings: Settings;
  private readonly presetsOnly: boolean;
  private readonly onSave: (params: ModelParams, presets: Record<string, ModelParams>) => void;
  private readonly onClose: (saved: boolean) => void;

  private mode: Mode = "list";
  private selected = 0;
  private addSel = 0;
  private presetSel = 0;
  private editTarget: string | null = null;
  /** Name being collected for the [custom] param flow. */
  private customName: string | null = null;
  /** Preset targeted by the confirm modal (null when not confirming). */
  private confirmTarget: string | null = null;
  /** Mode the confirm modal returns to (scoped to where it was opened). */
  private confirmReturnMode: Mode = "presets";
  /** Active tab — "params" is the parameter editor, "settings" is the settings tab. */
  private tab: Tab = "params";
  /** Selected row in the settings tab. */
  private settingsSel = 0;
  private statusDisplaySel = 0;
  /** Active inline-edit buffer (edit / preset-name / custom-name / custom-value). */
  private edit: InlineEdit | null = null;

  private cachedLines: readonly string[] | undefined;
  private cachedWidth = 0;
  /** Snapshot taken at construction; Esc saves only when this differs. */
  private readonly initialSnapshot: string;

  private snapshot(): string {
    type JsonValue = string | number | boolean | null | JsonValue[] | { [k: string]: JsonValue };
    const norm = (o: JsonValue): JsonValue => {
      if (Array.isArray(o)) return o.map(norm);
      if (typeof o === "object" && o !== null) {
        return Object.fromEntries(
          Object.entries(o)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, v]) => [k, norm(v)]),
        );
      }
      return o;
    };
    return JSON.stringify({
      params: norm(this.params as JsonValue),
      presets: norm(this.presets as JsonValue),
      settings: norm(this.settings as JsonValue),
    });
  }

  private isDirty(): boolean {
    return this.snapshot() !== this.initialSnapshot;
  }

  constructor(opts: ParamEditorOptions) {
    this.theme = opts.theme;
    this.tui = opts.tui;
    this.modelLabel = opts.modelLabel;
    this.rows = opts.rows;
    this.params = opts.params;
    this.presets = opts.presets;
    this.modelMaxTokens = opts.modelMaxTokens;
    this.modelDefaults = opts.modelDefaults;
    this.settings = opts.settings;
    this.presetsOnly = opts.presetsOnly ?? false;
    this.onSave = opts.onSave;
    if (this.presetsOnly) this.mode = "presets";
    this.onClose = opts.onClose;
    this.initialSnapshot = this.snapshot();
  }

  invalidate(): void {
    this.cachedLines = undefined;
  }

  render(width: number): readonly string[] {
    if (this.cachedLines && this.cachedWidth === width) return this.cachedLines;
    const inner = this.innerRows();
    const contentWidth = Math.max(1, width - 2 - 4);
    const footer = this.footerLines(contentWidth);
    const content = this.buildContent(contentWidth);
    const room = inner - footer.length - (this.presetsOnly ? 0 : 1); // tab bar takes one row
    let body: string[];
    if (content.length > room) {
      const hidden = content.length - room + 1;
      body = [...content.slice(0, Math.max(0, room - 1)), this.theme.fg("dim", `↓ ${hidden} more`)];
    } else {
      body = [...content, ...Array<string>(Math.max(0, room - content.length)).fill("")];
    }
    body.push(...footer);
    this.cachedLines = frame(
      this.presetsOnly ? body : [this.tabBar(), ...body],
      width,
      this.theme,
      this.titlePill(),
    );
    this.cachedWidth = width;
    return this.cachedLines;
  }

  handleInput(data: string): void {
    if (
      this.mode === "edit" ||
      this.mode === "preset-name" ||
      this.mode === "custom-name" ||
      this.mode === "custom-value" ||
      this.mode === "settings-path"
    ) {
      this.handleInlineEdit(data);
      this.invalidate();
      return;
    }

    if (this.mode === "status-display") {
      const modes = this.statusDisplayModes();
      if (matchesKey(data, Key.up)) {
        this.statusDisplaySel = (this.statusDisplaySel + modes.length - 1) % modes.length;
      } else if (matchesKey(data, Key.down)) {
        this.statusDisplaySel = (this.statusDisplaySel + 1) % modes.length;
      } else if (matchesKey(data, Key.enter)) {
        this.settings.statusDisplay = modes[this.statusDisplaySel];
        this.mode = "list";
      } else if (matchesKey(data, Key.escape)) {
        this.mode = "list";
      }
      this.invalidate();
      return;
    }

    if (this.mode === "add") {
      const items = this.addMenuItems();
      if (items.length === 0) {
        this.mode = "list";
        this.invalidate();
        return;
      }
      if (matchesKey(data, Key.up)) this.addSel = (this.addSel + items.length - 1) % items.length;
      else if (matchesKey(data, Key.down)) this.addSel = (this.addSel + 1) % items.length;
      else if (matchesKey(data, Key.enter)) {
        const item = items[this.addSel];
        if (item === CUSTOM_ROW) {
          this.edit = { buffer: "", cursor: 0 };
          this.mode = "custom-name";
        } else {
          this.addParam(item);
        }
      } else if (matchesKey(data, Key.escape)) this.mode = "list";
      this.invalidate();
      return;
    }

    if (this.mode === "confirm") {
      if (data === "y") {
        const name = this.confirmTarget;
        if (name) this.presets[name] = { ...this.params };
        this.mode = this.confirmReturnMode;
        this.confirmTarget = null;
        this.invalidate();
        return;
      }
      if (data === "n" || matchesKey(data, Key.escape)) {
        this.mode = this.confirmReturnMode;
        this.confirmTarget = null;
        this.invalidate();
        return;
      }
      this.invalidate();
      return;
    }

    if (this.mode === "presets") {
      const names = Object.keys(this.presets);
      if (this.presetsOnly) {
        if (names.length > 0) {
          if (matchesKey(data, Key.up)) this.presetSel = (this.presetSel + names.length - 1) % names.length;
          else if (matchesKey(data, Key.down)) this.presetSel = (this.presetSel + 1) % names.length;
          else if (matchesKey(data, Key.enter)) {
            const name = names[this.presetSel];
            if (name) this.applyPreset(name);
            this.onSave(this.params, this.presets);
            this.onClose(true);
            return;
          }
        }
        if (matchesKey(data, Key.escape)) {
          this.onClose(false);
          return;
        }
        this.invalidate();
        return;
      }
      if (names.length > 0) {
        if (matchesKey(data, Key.up)) this.presetSel = (this.presetSel + names.length - 1) % names.length;
        else if (matchesKey(data, Key.down)) this.presetSel = (this.presetSel + 1) % names.length;
        else if (matchesKey(data, Key.enter)) {
          const name = names[this.presetSel];
          if (name) this.applyPreset(name);
          if (this.settings.applyPresetImmediately) {
            this.onSave(this.params, this.presets);
            this.onClose(true);
            return;
          }
          this.mode = "list";
        } else if (data === "d") {
          const name = names[this.presetSel];
          if (name) {
            delete this.presets[name];
            this.presetSel = 0;
          }
        } else if (data === "u") {
          const name = names[this.presetSel];
          if (name) {
            this.confirmTarget = name;
            this.confirmReturnMode = "presets";
            this.mode = "confirm";
          }
        }
      }
      if (data === "s") {
        this.edit = { buffer: "", cursor: 0 };
        this.mode = "preset-name";
      } else if (matchesKey(data, Key.escape)) {
        this.mode = "list";
      }
      this.invalidate();
      return;
    }

    // settings tab
    if (this.tab === "settings") {
      if (matchesKey(data, Key.tab)) {
        this.tab = "params";
        this.invalidate();
        return;
      }
      if (data === "q") {
        if (this.isDirty()) {
          this.onSave(this.params, this.presets);
          this.onClose(true);
        } else {
          this.onClose(false); // nothing changed: don't save or update
        }
        return;
      }
      if (matchesKey(data, Key.escape)) {
        this.onClose(false); // close without saving
        return;
      }
      const rows = this.settingsRows();
      if (matchesKey(data, Key.up)) {
        this.settingsSel = (this.settingsSel + rows.length - 1) % rows.length;
      } else if (matchesKey(data, Key.down)) {
        this.settingsSel = (this.settingsSel + 1) % rows.length;
      } else if (matchesKey(data, Key.enter)) {
        const row = rows[this.settingsSel];
        if (row?.key === "debugLogPath") {
          const cur = this.settings.debugLogPath ?? "";
          this.edit = { buffer: cur, cursor: cur.length };
          this.mode = "settings-path";
        } else if (row?.key === "statusDisplay") {
          this.statusDisplaySel = this.statusDisplayModes().indexOf(this.settings.statusDisplay ?? "names");
          this.mode = "status-display";
        } else if (row) {
          this.settings[row.key] = !(this.settings[row.key] === true);
        }
      } else if (
        matchesKey(data, Key.left) ||
        matchesKey(data, Key.right) ||
        data === " "
      ) {
        const row = rows[this.settingsSel];
        if (row?.key === "statusDisplay") {
          const modes = this.statusDisplayModes();
          const cur = this.settings.statusDisplay ?? "names";
          const next = modes[(modes.indexOf(cur) + 1) % modes.length];
          this.settings.statusDisplay = next;
        } else if (row && row.key !== "debugLogPath") {
          this.settings[row.key] = !(this.settings[row.key] === true);
        }
      }
      this.invalidate();
      return;
    }

    // list mode
    const count = this.rows.length + 1; // + the add row
    if (matchesKey(data, Key.up)) {
      this.selected = (this.selected + count - 1) % count;
    } else if (matchesKey(data, Key.down)) {
      this.selected = (this.selected + 1) % count;
    } else if (matchesKey(data, Key.enter)) {
      if (this.selected >= this.rows.length) {
        this.addSel = 0;
        this.mode = "add";
      } else {
        const name = this.rows[this.selected];
        const cur = this.params[name];
        const text = cur === undefined ? "" : String(cur);
        this.editTarget = name;
        this.edit = { buffer: text, cursor: text.length };
        this.mode = "edit";
      }
    } else if (matchesKey(data, Key.shift("left"))) {
      this.stepSelected(-1, this.rows[this.selected] && getProfile(this.rows[this.selected])?.integer ? 1 : 0.05);
    } else if (matchesKey(data, Key.shift("right"))) {
      this.stepSelected(1, this.rows[this.selected] && getProfile(this.rows[this.selected])?.integer ? 1 : 0.05);
    } else if (matchesKey(data, Key.alt("left"))) {
      this.stepSelected(-1, this.altStep(this.rows[this.selected]));
    } else if (matchesKey(data, Key.alt("right"))) {
      this.stepSelected(1, this.altStep(this.rows[this.selected]));
    } else if (matchesKey(data, Key.left)) {
      this.stepSelected(-1);
    } else if (matchesKey(data, Key.right)) {
      this.stepSelected(1);
    } else if (data === "x" || matchesKey(data, Key.backspace)) {
      if (this.selected < this.rows.length) delete this.params[this.rows[this.selected]];
    } else if (matchesKey(data, Key.delete)) {
      this.removeSelected();
    } else if (data === "p") {
      this.presetSel = 0;
      this.mode = "presets";
    } else if (matchesKey(data, Key.tab)) {
      this.tab = "settings";
    } else if (data === "q") {
      if (this.isDirty()) {
        this.onSave(this.params, this.presets);
        this.onClose(true);
      } else {
        this.onClose(false); // nothing changed: don't save or update
      }
      return;
    }
    if (matchesKey(data, Key.escape)) {
      this.onClose(false); // close without saving
      return;
    }
    this.invalidate();
  }

  // ------------------------------------------------------------------
  // inline editing (edit / preset-name / custom-name / custom-value)
  // ------------------------------------------------------------------

  private handleInlineEdit(data: string): void {
    const ed = this.edit;
    if (!ed) return;
    if (matchesKey(data, "enter")) {
      this.commitInlineEdit();
      return;
    }
    if (matchesKey(data, "escape")) {
      this.cancelInlineEdit();
      return;
    }
    if (matchesKey(data, "left") || matchesKey(data, "ctrl+b")) moveCursorByChars(ed, -1);
    else if (matchesKey(data, "right") || matchesKey(data, "ctrl+f")) moveCursorByChars(ed, 1);
    else if (matchesKey(data, "home") || matchesKey(data, "ctrl+a")) ed.cursor = 0;
    else if (matchesKey(data, "end") || matchesKey(data, "ctrl+e")) ed.cursor = ed.buffer.length;
    else if (matchesKey(data, "backspace")) {
      const before = ed.cursor;
      moveCursorByChars(ed, -1);
      deleteInlineRange(ed, ed.cursor, before);
    } else if (matchesKey(data, "delete") || matchesKey(data, "ctrl+d")) {
      const start = ed.cursor;
      moveCursorByChars(ed, 1);
      deleteInlineRange(ed, start, ed.cursor);
    } else if (matchesKey(data, "ctrl+u")) {
      ed.buffer = "";
      ed.cursor = 0;
    } else if (isPlainInput(data)) {
      insertInlineText(ed, data);
    }
  }

  private commitInlineEdit(): void {
    const ed = this.edit;
    const t = (ed?.buffer ?? "").trim();
    if (this.mode === "edit" && this.editTarget) {
      if (t === "") delete this.params[this.editTarget];
      else this.params[this.editTarget] = parseValue(t);
      this.editTarget = null;
      this.mode = "list";
      this.edit = null;
      return;
    }
    if (this.mode === "preset-name") {
      if (t) this.presets[t] = { ...this.params };
      this.mode = "presets";
      this.edit = null;
      return;
    }
    if (this.mode === "custom-name") {
      if (t) {
        this.customName = t;
        this.edit = { buffer: "", cursor: 0 };
        this.mode = "custom-value";
      }
      return; // empty name: stay in custom-name
    }
    if (this.mode === "custom-value") {
      const name = this.customName;
      this.customName = null;
      if (name && t !== "") this.addCustomParam(name, parseValue(t));
      this.mode = "list";
    }
    if (this.mode === "settings-path") {
      if (t) this.settings.debugLogPath = t;
      else delete this.settings.debugLogPath;
      this.mode = "list";
    }
    this.edit = null;
  }

  private cancelInlineEdit(): void {
    if (this.mode === "edit") {
      this.editTarget = null;
      this.mode = "list";
    } else if (this.mode === "preset-name") {
      this.mode = "presets";
    } else if (this.mode === "custom-name") {
      this.mode = "add";
    } else if (this.mode === "custom-value") {
      this.customName = null;
      this.mode = "add";
    } else if (this.mode === "settings-path") {
      this.mode = "list";
    }
    this.edit = null;
  }

  // ------------------------------------------------------------------
  // state changes
  // ------------------------------------------------------------------

  private stepSelected(delta: 1 | -1, stepOverride?: number): void {
    const name = this.rows[this.selected];
    const profile = getProfile(name);
    if (!profile) return; // custom/unknown param: no step profile
    const cur = this.params[name];
    if (cur !== undefined && typeof cur !== "number") return; // non-numeric value
    const maxOverride = name === "max_tokens" ? this.modelMaxTokens : undefined;
    const step = stepOverride ?? (profile.integer ? 1 : 0.1);
    this.params[name] = stepValue(cur, delta, profile, maxOverride, step);
  }

  /** Whole-number step for alt+arrow: 1 for decimals, 10s/100s/1000s for integers. */
  private altStep(name: string): number {
    const profile = getProfile(name);
    if (!profile || !profile.integer) return 1;
    const cur = this.params[name];
    const v = typeof cur === "number" ? Math.abs(cur) : 0;
    if (v < 1) return 5;
    const d = Math.floor(Math.log10(v));
    // 5, 25, 50, 250, 500, 2500, 5000, ... (alternating x5, x2 per decade)
    return 5 * Math.pow(5, Math.ceil(d / 2)) * Math.pow(2, Math.floor(d / 2));
  }

  /** Del: clear the value and, for non-default params, remove the row. */
  private removeSelected(): void {
    if (this.selected >= this.rows.length) return; // add row
    const name = this.rows[this.selected];
    delete this.params[name];
    if (CURATED_PARAMS.some((p) => p.name === name)) return; // defaults stay
    this.rows.splice(this.selected, 1);
    if (this.selected >= this.rows.length) this.selected = this.rows.length;
  }

  private addableExtras(): typeof EXTRA_PARAMS {
    return EXTRA_PARAMS.filter((p) => !this.rows.includes(p.name));
  }

  /** Entries in the add menu: known extras plus the [custom] option. */
  private addMenuItems(): string[] {
    return [...this.addableExtras().map((p) => p.name), CUSTOM_ROW];
  }

  private addParam(name: string): void {
    if (!this.rows.includes(name)) this.rows.push(name);
    this.selected = this.rows.length - 1;
    this.mode = "list";
  }

  private addCustomParam(name: string, value: ParamValue): void {
    if (!this.rows.includes(name)) this.rows.push(name);
    this.params[name] = value;
    this.selected = this.rows.length - 1;
    this.mode = "list";
  }

  private applyPreset(name: string): void {
    const preset = this.presets[name];
    for (const key of Object.keys(this.params)) delete this.params[key];
    Object.assign(this.params, preset);
    for (const key of Object.keys(preset)) if (!this.rows.includes(key)) this.rows.push(key);
    this.selected = 0;
  }

  private matchedPreset(): string | undefined {
    const norm = (p: ModelParams) =>
      JSON.stringify(Object.entries(p).sort(([a], [b]) => a.localeCompare(b)));
    const current = norm(this.params);
    for (const [name, preset] of Object.entries(this.presets)) {
      if (norm(preset) === current) return name;
    }
    return undefined;
  }

  // ------------------------------------------------------------------
  // rendering
  // ------------------------------------------------------------------

  private tabBar(): string {
    const tabs: Array<{ id: Tab; label: string }> = [
      { id: "params", label: "Params" },
      { id: "settings", label: "Settings" },
    ];
    if (this.mode === "presets") {
      return this.theme.fg("accent", this.theme.bold("[Presets]"));
    }
    return tabs
      .map((t) =>
        t.id === this.tab
          ? this.theme.fg("accent", this.theme.bold(`[${t.label}]`))
          : this.theme.fg("dim", ` ${t.label} `),
      )
      .join("  ");
  }

  private innerRows(): number {
    const rows = this.tui?.terminal.rows ?? 24;
    const available = Math.max(MIN_INNER_ROWS + FRAME_CHROME, Math.floor(rows * 0.85));
    return Math.max(MIN_INNER_ROWS, Math.min(PREFERRED_INNER_ROWS, available - FRAME_CHROME));
  }

  private titlePill(): string {
    if (this.presetsOnly) return "Presets";
    if (this.tab === "settings") return "Settings";
    if (this.mode === "add") return "Add param";
    if (this.mode === "confirm") return "Confirm overwrite";
    if (this.mode === "presets") return `Model: ${this.modelLabel}`;
    if (this.mode === "preset-name") return "Save preset";
    if (this.mode === "custom-name") return "Custom param";
    if (this.mode === "custom-value") return "Custom param";
    const preset = this.matchedPreset();
    return preset ? `Model: ${this.modelLabel} · preset: ${preset}` : `Model: ${this.modelLabel}`;
  }

  private hints(): KeyHint[] {
    if (this.presetsOnly) {
      return [
        { key: "↑↓", label: "select" },
        { key: "enter", label: "apply" },
        { key: "esc", label: "cancel" },
      ];
    }
    if (this.tab === "settings") {
      return [
        { key: "↑↓", label: "select" },
        { key: "←/→", label: "toggle" },
        { key: "enter", label: "edit path" },
        { key: "tab", label: "params" },
        { key: "q", label: "save & close" },
        { key: "esc", label: "close" },
      ];
    }
    switch (this.mode) {
      case "edit":
        return [
          { key: "enter", label: "save" },
          { key: "esc", label: "cancel" },
          { key: "←/→", label: "move" },
        ];
      case "add":
        return [
          { key: "↑↓", label: "select" },
          { key: "enter", label: "add" },
          { key: "esc", label: "back" },
        ];
      case "presets":
        return [
          { key: "↑↓", label: "select" },
          { key: "enter", label: "apply" },
          { key: "u", label: "overwrite" },
          { key: "s", label: "save" },
          { key: "d", label: "delete" },
          { key: "esc", label: "back" },
        ];
      case "confirm":
        return [
          { key: "y", label: "accept" },
          { key: "n", label: "cancel" },
        ];
      case "preset-name":
        return [
          { key: "enter", label: "save" },
          { key: "esc", label: "back" },
        ];
      case "custom-name":
        return [
          { key: "enter", label: "continue" },
          { key: "esc", label: "back" },
        ];
      case "custom-value":
        return [
          { key: "enter", label: "add" },
          { key: "esc", label: "back" },
        ];
      default:
        return [
          { key: "↑↓", label: "select" },
          { key: "←/→", label: "adjust 0.1" },
          { key: "shift+←/→", label: "adjust 0.05" },
          { key: "alt+←/→", label: "adjust whole" },
          { key: "enter", label: "edit" },
          { key: "p", label: "presets" },
          { key: "tab", label: "settings" },
          { key: "x", label: "clear" },
          { key: "del", label: "remove" },
          { key: "q", label: "save & close" },
          { key: "esc", label: "close" },
        ];
    }
  }

  private footerLines(width: number): string[] {
    const line = formatHintLine(this.hints(), this.theme);
    return [divider(width, this.theme), ...wrapTextWithAnsi(line, width)];
  }

  private renderInlineEdit(): string {
    const ed = this.edit;
    if (!ed) return "";
    clampInlineCursor(ed);
    const text = `${ed.buffer.slice(0, ed.cursor)}█${ed.buffer.slice(ed.cursor)}`;
    return this.theme.fg("accent", text);
  }

  private settingsRows(): Array<{ key: "applyPresetImmediately" | "debug" | "debugLogPath" | "statusDisplay"; label: string; hint: string }> {
    return [
      {
        key: "applyPresetImmediately",
        label: "Apply preset immediately",
        hint: "Applying a preset saves and closes the modal",
      },
      {
        key: "debug",
        label: "Debug logging",
        hint: "Log debugging information",
      },
      {
        key: "debugLogPath",
        label: "Debug log path",
        hint: "File the debug log is appended to (default /tmp/pi-sampling.log)",
      },
      {
        key: "statusDisplay",
        label: "Status display",
        hint: "How params appear in the status bar",
      },
    ];
  }

  private statusDisplayModes(): StatusDisplay[] {
    return ["names", "icons", "short", "icons+short"];
  }

  private buildContent(width: number): string[] {
    const labelW = Math.min(42, Math.max(10, Math.floor(width * 0.45)));

    if (this.tab === "settings" && this.mode === "status-display") {
      const modes = this.statusDisplayModes();
      const lines: string[] = [this.theme.fg("muted", "status display")];
      modes.forEach((m, i) => {
        const sel = i === this.statusDisplaySel;
        const label = m === "icons+short" ? "icons + short" : m;
        lines.push(sel ? this.theme.fg("accent", `› ${label}`) : `  ${label}`);
      });
      return lines;
    }

    if (this.tab === "settings") {
      if (this.mode === "settings-path") {
        return [
          this.theme.fg("muted", "debug log path"),
          "  " + this.renderInlineEdit(),
        ];
      }
      const lines: string[] = [];
      this.settingsRows().forEach((row, i) => {
        if (row.key === "debugLogPath") {
          lines.push(this.row(labelW, row.label, this.settings.debugLogPath ?? "/tmp/pi-sampling.log", i === this.settingsSel));
        } else if (row.key === "statusDisplay") {
          lines.push(this.row(labelW, row.label, this.settings.statusDisplay ?? "names", i === this.settingsSel));
        } else {
          const on = this.settings[row.key] === true;
          lines.push(this.row(labelW, row.label, on ? "on" : "off", i === this.settingsSel));
        }
        lines.push(this.theme.fg("dim", `  ${row.hint}`));
      });
      return lines;
    }

    if (this.mode === "custom-name" || this.mode === "custom-value") {
      const lines: string[] = [];
      if (this.mode === "custom-name") {
        lines.push(this.theme.fg("muted", "name"));
      } else {
        lines.push(this.theme.fg("muted", `value for ${displayName(this.customName ?? "?")}`));
      }
      lines.push("  " + this.renderInlineEdit());
      return lines;
    }

    if (this.mode === "add") {
      const lines: string[] = [];
      const items = this.addMenuItems();
      if (items.length === 0) {
        lines.push(this.theme.fg("muted", "  (no more params to add)"));
      } else {
        items.forEach((name, i) => {
          const sel = i === this.addSel;
          lines.push(sel ? this.theme.fg("accent", `› ${displayName(name)}`) : `  ${displayName(name)}`);
        });
      }
      return lines;
    }

    if (this.mode === "confirm") {
      return [
        this.theme.fg("accent", `Overwrite preset "${this.confirmTarget ?? "?"}" with current values?`),
      ];
    }

    if (this.mode === "presets" || this.mode === "preset-name") {
      const lines: string[] = [];
      if (this.mode === "preset-name") {
        lines.push(this.theme.fg("muted", "preset name"));
        lines.push("  " + this.renderInlineEdit());
        return lines;
      }
      const names = Object.keys(this.presets);
      if (names.length === 0) {
        lines.push(
          this.theme.fg(
            "muted",
            this.presetsOnly ? "  (no presets)" : "  (no presets — press s to save the current values)",
          ),
        );
      } else {
        names.forEach((name, i) => {
          const sel = i === this.presetSel;
          const summary = Object.entries(this.presets[name])
            .map(([k, v]) => `${k}=${v}`)
            .join(" ");
          lines.push(this.row(labelW, name, summary, sel));
        });
      }
      return lines;
    }

    // list / edit
    const lines: string[] = [];
    this.rows.forEach((name, i) => {
      const sel = i === this.selected;
      const editing = this.mode === "edit" && this.editTarget === name;
      const value = this.params[name];
      const profile = getProfile(name);
      if (!editing && profile && profile.slider !== false && (typeof value === "number" || value === undefined)) {
        lines.push(this.rowWithBar(labelW, displayName(name), this.bar(profile, value), formatValue(value), sel, this.defaultMarker(name, value), width));
        return;
      }
      const text = editing ? this.renderInlineEdit() : formatValue(value);
      lines.push(this.row(labelW, displayName(name), text, sel, this.defaultMarker(name, value), width));
    });
    lines.push(this.row(labelW, ADD_ROW, "", this.selected === this.rows.length));
    return lines;
  }

  private row(labelW: number, label: string, value: string, sel: boolean, marker?: string, contentWidth?: number): string {
    const left = (sel ? "› " : "  ") + label;
    const text = left.padEnd(labelW + 2) + value;
    if (!marker) return sel ? this.theme.fg("accent", text) : text;
    const width = contentWidth ?? text.length + marker.length;
    const pad = Math.max(1, width - text.length - marker.length);
    const withMarker = text + " ".repeat(pad) + marker;
    return sel ? this.theme.fg("accent", withMarker) : withMarker;
  }

  /** Dimmed "~ <default>" marker for the model's provider default, if any. */
  private defaultMarker(name: string, value: ParamValue | undefined): string | undefined {
    const d = this.modelDefaults?.[name];
    if (typeof d !== "number") return undefined;
    if (typeof value === "number" && value === d) return undefined;
    return this.theme.fg("dim", `~ ${formatValue(d)}`);
  }

  /** Horizontal volume-style bar for a ranged param; unset shows 0%. */
  private bar(profile: ParamProfile, value: ParamValue | undefined): string {
    const width = 20;
    const max = profile.name === "max_tokens" && this.modelMaxTokens ? this.modelMaxTokens : profile.max;
    const v = typeof value === "number" ? value : profile.min;
    const frac = Math.min(1, Math.max(0, (v - profile.min) / (max - profile.min)));
    const filled = Math.round(frac * width);
    return this.theme.fg("accent", "█".repeat(filled)) + this.theme.fg("dim", "░".repeat(width - filled));
  }

  private rowWithBar(labelW: number, label: string, bar: string, value: string, sel: boolean, marker?: string, contentWidth?: number): string {
    const left = (sel ? "› " : "  ") + label;
    const text = left.padEnd(labelW + 2) + bar + " " + value;
    if (!marker) return sel ? this.theme.fg("accent", text) : text;
    const width = contentWidth ?? text.length + marker.length;
    const pad = Math.max(1, width - text.length - marker.length);
    const withMarker = text + " ".repeat(pad) + marker;
    return sel ? this.theme.fg("accent", withMarker) : withMarker;
  }
}

// ------------------------------------------------------------------
// inline-edit helpers (code-point aware, single-line)
// ------------------------------------------------------------------

function clampInlineCursor(ed: InlineEdit): void {
  ed.cursor = Math.max(0, Math.min(ed.cursor, ed.buffer.length));
}

interface InlineChar {
  ch: string;
  start: number;
  end: number;
}

function inlineChars(text: string): InlineChar[] {
  const out: InlineChar[] = [];
  let offset = 0;
  for (const ch of text) {
    out.push({ ch, start: offset, end: offset + ch.length });
    offset += ch.length;
  }
  return out;
}

function codeUnitToCharIndex(chars: InlineChar[], cursor: number): number {
  let index = 0;
  while (index < chars.length && (chars[index]?.end ?? Infinity) <= cursor) index += 1;
  return index;
}

function charIndexToCodeUnit(chars: InlineChar[], index: number, textLength: number): number {
  if (index <= 0) return 0;
  if (index >= chars.length) return textLength;
  return chars[index]?.start ?? textLength;
}

function moveCursorByChars(ed: InlineEdit, delta: number): void {
  const chars = inlineChars(ed.buffer);
  const index = codeUnitToCharIndex(chars, ed.cursor);
  ed.cursor = charIndexToCodeUnit(chars, index + delta, ed.buffer.length);
}

function insertInlineText(ed: InlineEdit, text: string): void {
  clampInlineCursor(ed);
  ed.buffer = `${ed.buffer.slice(0, ed.cursor)}${text}${ed.buffer.slice(ed.cursor)}`;
  ed.cursor += text.length;
}

function deleteInlineRange(ed: InlineEdit, start: number, end: number): void {
  const s = Math.max(0, Math.min(start, ed.buffer.length));
  const e = Math.max(s, Math.min(end, ed.buffer.length));
  ed.buffer = `${ed.buffer.slice(0, s)}${ed.buffer.slice(e)}`;
  ed.cursor = s;
}

function isPlainInput(data: string): boolean {
  return data.length === 1 && data >= " " && data !== "\x7f";
}

// ------------------------------------------------------------------
// frame helpers (rounded-light border, title pill, divider, hints)
// ------------------------------------------------------------------

function pad(text: string, width: number): string {
  const truncated = truncateToWidth(text, width, "");
  return `${truncated}${" ".repeat(Math.max(0, width - visibleWidth(truncated)))}`;
}

function divider(width: number, theme: Theme): string {
  return theme.fg("dim", "─".repeat(Math.max(1, width)));
}

function formatHintLine(hints: KeyHint[], theme: Theme): string {
  return hints
    .map((h) => `${theme.fg("accent", h.key)} ${theme.fg("dim", h.label)}`)
    .join(theme.fg("dim", " · "));
}

function frame(lines: readonly string[], width: number, theme: Theme, title: string): string[] {
  const border = (s: string) => theme.fg("borderAccent", s);
  const inner = Math.max(1, width - 2);
  const paddingX = 2;
  const paddingY = 1;
  const contentWidth = Math.max(1, inner - paddingX * 2);

  const titlePlain = ` ${truncateToWidth(title, Math.max(1, inner - 4), "…")} `;
  const titleVisible = visibleWidth(titlePlain);
  const leftDash = 2;
  const rightDash = Math.max(1, inner - leftDash - titleVisible);
  const top =
    `${border("╭")}${border("─".repeat(leftDash))}` +
    `${theme.fg("accent", theme.bold(titlePlain))}` +
    `${border("─".repeat(rightDash))}${border("╮")}`;

  const blank = `${border("│")}${" ".repeat(inner)}${border("│")}`;
  const out: string[] = [top];
  for (let i = 0; i < paddingY; i += 1) out.push(blank);
  for (const line of lines) {
    out.push(
      `${border("│")}${" ".repeat(paddingX)}${pad(line, contentWidth)}${" ".repeat(paddingX)}${border("│")}`,
    );
  }
  for (let i = 0; i < paddingY; i += 1) out.push(blank);
  out.push(`${border("╰")}${border("─".repeat(inner))}${border("╯")}`);
  return out.map((line) => truncateToWidth(line, width, ""));
}
