/**
 * pi-model-parameters — per-model sampling parameters with a /mp TUI.
 *
 * Persistence: ~/.pi/agent/model-params.json (+ optional .pi/model-params.json
 * project override). Application: a streamSimple wrapper registered on each
 * affected provider injects saved params into every request for that model.
 */
import { appendFileSync } from "node:fs";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext, ThemeColor } from "@earendil-works/pi-coding-agent";
import type {
  Api,
  AssistantMessageEventStream,
  Model,
  SimpleStreamOptions,
  TranscriptContext,
} from "@earendil-works/pi-ai";
import { getApiProvider, registerBuiltInApiProviders } from "@earendil-works/pi-ai/compat";
import { ParamEditor } from "./param-editor.ts";
import { CURATED_PARAMS, type ModelParams } from "./profiles.ts";
import { loadConfig, loadSettings, modelKey, saveConfig, type Config } from "./store.ts";

const STATUS_KEY = "model-params";

type StreamSimpleFn = (
  model: Model<Api>,
  context: TranscriptContext,
  options?: SimpleStreamOptions,
) => AssistantMessageEventStream;

/** In-memory "provider:modelId" → params, hydrated from disk on session start and saves. */
const store = new Map<string, ModelParams>();
/** Providers currently wrapped with our interceptor. */
const intercepted = new Set<string>();
/** APIs we already warned about (custom wire protocols we cannot wrap). */
const warnedApis = new Set<string>();

function loadStore(cwd: string): void {
  store.clear();
  for (const [key, entry] of Object.entries(loadConfig(cwd))) {
    if (Object.keys(entry.params).length > 0) store.set(key, entry.params);
  }
}

/**
 * Interceptor for one provider: models without saved params pass through
 * untouched; models with params get `temperature` via options and everything
 * else merged into the request body through onPayload.
 */
function makeInterceptor(providerId: string, base: StreamSimpleFn): StreamSimpleFn {
  return (model, context, options) => {
    const params = store.get(modelKey(providerId, model.id));
    if (!params || Object.keys(params).length === 0) return base(model, context, options);

    const { temperature, ...rest } = params;
    const enriched: SimpleStreamOptions = {
      ...options,
      ...(typeof temperature === "number" ? { temperature } : {}),
      ...(Object.keys(rest).length > 0
        ? {
            onPayload: (payload: unknown, m: Model<Api>) => {
              Object.assign(payload as Record<string, unknown>, rest);
              return options?.onPayload?.(payload, m);
            },
          }
        : {}),
    };
    return base(model, context, enriched);
  };
}

/**
 * Register the interceptor on every provider that has params, and unregister
 * it from providers that no longer do. `api` is resolved from the registry,
 * preferring the api of a model that actually has params (a provider's models
 * can mix apis; the wrapper only applies to the matching api).
 */
function syncInterceptors(
  pi: ExtensionAPI,
  registryModels: Model<Api>[],
  notify?: (msg: string) => void,
): void {
  const apiByProvider = new Map<string, Api>();
  for (const m of registryModels) {
    if (!apiByProvider.has(m.provider) && store.has(modelKey(m.provider, m.id))) {
      apiByProvider.set(m.provider, m.api);
    }
  }
  for (const m of registryModels) {
    if (!apiByProvider.has(m.provider)) apiByProvider.set(m.provider, m.api);
  }

  const wanted = new Set<string>();
  for (const key of store.keys()) {
    const params = store.get(key);
    if (params && Object.keys(params).length > 0) wanted.add(key.slice(0, key.indexOf(":")));
  }

  for (const [provider, api] of apiByProvider) {
    if (!wanted.has(provider)) continue;
    const impl = getApiProvider(api);
    if (!impl) {
      if (!warnedApis.has(api)) {
        warnedApis.add(api);
        notify?.(`Cannot apply params for provider "${provider}": unsupported api "${api}"`);
      }
      continue;
    }
    intercepted.add(provider);
    pi.registerProvider(provider, { api, streamSimple: makeInterceptor(provider, impl.streamSimple) });
  }

  for (const provider of [...intercepted]) {
    if (!wanted.has(provider)) {
      pi.unregisterProvider(provider);
      intercepted.delete(provider);
    }
  }
}

const PARAM_ICONS: Record<string, string> = {
  temperature: "❄",
  top_p: "◉",
  top_k: "▤",
  min_p: "▽",
  max_tokens: "⬢",
  repetition_penalty: "↻",
  presence_penalty: "✦",
  frequency_penalty: "∿",
  seed: "❖",
};

const PARAM_SHORT: Record<string, string> = {
  temperature: "t",
  top_p: "tp",
  top_k: "tk",
  min_p: "mp",
  max_tokens: "mt",
  repetition_penalty: "rp",
  presence_penalty: "pp",
  frequency_penalty: "fp",
  seed: "sd",
};

function statusText(key: string, theme: { fg: (color: ThemeColor, text: string) => string }): string | undefined {
  const params = store.get(key);
  if (!params || Object.keys(params).length === 0) return undefined;
  const mode = loadSettings().statusDisplay ?? "names";
  const text = Object.entries(params)
    .map(([k, v]) => {
      const icon = PARAM_ICONS[k];
      const short = PARAM_SHORT[k];
      if (mode === "icons" && icon) return `${theme.fg("accent", icon)} ${v}`;
      if (mode === "short" && short) return `${theme.fg("accent", short)}=${v}`;
      if (mode === "icons+short" && icon && short) return `${theme.fg("accent", `${icon} ${short}`)}=${v}`;
      return `${theme.fg("accent", k)}=${v}`;
    })
    .join(" ");
  return `⚙ ${text}`;
}

export default function (pi: ExtensionAPI) {
  // Ensure getApiProvider() resolves the built-in api implementations.
  registerBuiltInApiProviders();

  pi.on("before_provider_request", (event) => {
    const settings = loadSettings();
    if (!settings.debug) return;
    const payload = event.payload as Record<string, unknown>;
    const sampling = Object.fromEntries(
      Object.entries(payload).filter(([, v]) => typeof v === "number" || typeof v === "boolean"),
    );
    appendFileSync(
      settings.debugLogPath ?? "/tmp/pi-sampling.log",
      JSON.stringify(sampling) + "\n",
    );
  });

  pi.on("session_start", (_event, ctx) => {
    loadStore(ctx.cwd);
    syncInterceptors(pi, ctx.modelRegistry.getAll());
    if (ctx.model) ctx.ui.setStatus(STATUS_KEY, statusText(modelKey(ctx.model.provider, ctx.model.id), ctx.ui.theme));
  });

  pi.on("model_select", (event, ctx) => {
    ctx.ui.setStatus(STATUS_KEY, statusText(modelKey(event.model.provider, event.model.id), ctx.ui.theme));
  });

  async function openEditor(
    ctx: ExtensionContext,
    command: string,
    presetsOnly: boolean,
  ): Promise<void> {
    if (!ctx.hasUI) return;
    if (ctx.mode !== "tui") {
      ctx.ui.notify(`/${command} requires the interactive TUI`, "error");
      return;
    }
    const model = ctx.model;
    if (!model) {
      ctx.ui.notify("No active model", "warning");
      return;
    }

    const cfg = loadConfig(ctx.cwd);
    const settings = loadSettings();
    const key = modelKey(model.provider, model.id);
    const entry = cfg[key] ?? { params: {}, presets: {} };
    const draft: ModelParams = { ...entry.params };
    const presets: Record<string, ModelParams> = structuredClone(entry.presets);
    const rows = [
      ...CURATED_PARAMS.map((p) => p.name),
      ...Object.keys(draft).filter((k) => !CURATED_PARAMS.some((p) => p.name === k)),
    ];

    const saved = await ctx.ui.custom<boolean>(
      (tui, theme, _kb, done) =>
        new ParamEditor({
          theme,
          tui,
          modelLabel: `${model.provider}/${model.id}`,
          rows,
          params: draft,
          presets,
          modelMaxTokens: model.maxTokens,
          modelDefaults: model.samplingParams,
          settings,
          presetsOnly,
          onSave: () => {},
          onClose: (saved) => done(saved),
        }),
      // 108 cols = longest hint (~98) + frame padding; wider wraps nothing,
      // narrower lets the hint wrap to a second line.
      { overlay: true, overlayOptions: { width: 108 } },
    );
    if (!saved) return;

    // Persist (project file if it exists, else global), then apply.
    const next: Config = structuredClone(cfg);
    next[key] = { params: draft, presets };
    const ok = saveConfig(ctx.cwd, next, settings);
    if (Object.keys(draft).length > 0) store.set(key, draft);
    else store.delete(key);
    syncInterceptors(pi, ctx.modelRegistry.getAll(), (msg) => ctx.ui.notify(msg, "warning"));
    ctx.ui.setStatus(STATUS_KEY, statusText(key, ctx.ui.theme));
    ctx.ui.notify(
      ok
        ? `Params saved for ${model.id}`
        : "Params applied for this session only (could not write config)",
      ok ? "info" : "warning",
    );
  }

  pi.registerShortcut("ctrl+shift+m", {
    description: "Edit sampling parameters for the active model",
    handler: (ctx) => openEditor(ctx, "mp", false),
  });

  pi.registerShortcut("ctrl+shift+n", {
    description: "Select and apply a model sampling parameter preset",
    handler: (ctx) => openEditor(ctx, "mpp", true),
  });

  pi.registerCommand("mp", {
    description: "Edit sampling parameters for the active model",
    handler: async (_args: string, ctx: ExtensionCommandContext) => openEditor(ctx, "mp", false),
  });

  pi.registerCommand("mpp", {
    description: "Select and apply a model sampling parameter preset",
    handler: async (_args: string, ctx: ExtensionCommandContext) => openEditor(ctx, "mpp", true),
  });
}
