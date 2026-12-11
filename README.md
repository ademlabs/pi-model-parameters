# pi-model-parameters

Per-model sampling parameters for the Pi coding agent, edited in a keyboard-driven TUI.

Tuning a model's sampling behavior shouldn't mean digging through a config file or restarting your session. With pi-model-parameters, you open the editor, nudge values with the arrow keys, save a preset when you find something that works, and apply it — all from the keyboard, all scoped to the active model. It's the difference between "let me tweak this" and "let me figure out where the config lives".

## Installation

From npm:

```bash
pi install npm:pi-model-parameters
```

From git:

```bash
pi install https://github.com/ademlabs/pi-model-parameters
```

Or from a local checkout:

```bash
pi install .
```

## Commands

| Command | Shortcut | What it does |
| ------- | -------- | ------------ |
| `/mp` | `Ctrl+Shift+M` | Open the parameter editor for the active model |
| `/mpp` | `Ctrl+Shift+N` | Open the presets picker for the active model |

## The editor

`/mp` opens a modal with the active model's parameters.

![Parameter editor](docs/editor.png)

| Key | Action |
| --- | ------ |
| `↑` / `↓` | Select a parameter |
| `←` / `→` | Step: 0.1 for decimals, 1 for integers |
| `Shift+←` / `Shift+→` | Fine step: 0.05 for decimals, 1 for integers |
| `Alt+←` / `Alt+→` | Whole-number jump, scaled to magnitude (5 / 25 / 50 / 250 / 500 / …) |
| `Enter` | Type an exact value |
| `x` / `Delete` | Clear / remove the parameter |
| `+ Add param` | Add a parameter not in the default list |
| `p` | Open the presets picker |
| `Tab` | Open the settings tab |
| `q` | Save and close (only if something changed) |
| `Esc` | Close without saving |

## Presets

Presets are named parameter sets scoped to a single model. The same name can hold different settings on different models.

| Key | Action |
| --- | ------ |
| `Enter` | Apply the selected preset (replaces the current params) |
| `s` | Save the current params as a new preset |
| `d` | Delete the selected preset |
| `u` | Update the selected preset with the current params |
| `Esc` | Back to the params list |

`/mpp` opens the picker directly — select a preset and press `Enter` to apply it.

![Presets picker](docs/presets.png)

## Settings

`Tab` from the params list opens the settings tab.

![Settings tab](docs/settings.png)

- **Apply preset immediately** — applying a preset saves and closes the modal right away.
- **Debug logging** — append every request's sampling params to the debug log.
- **Debug log path** — file the log is appended to (default `/tmp/pi-sampling.log`). `Enter` to edit; empty resets to the default.
- **Status display** — how params appear in the status bar: `names`, `icons`, `short`, or `icons+short`. `Enter` opens a picker; `←`/`→`/space cycles.

`q` saves and closes (only if something changed). `Esc` closes without saving.

## Parameters

| Parameter | Type | Range |
| --------- | ---- | ----- |
| `temperature` | number | 0.0–2.0 |
| `top_p` | number | 0.0–1.0 |
| `top_k` | integer | 1–1000 |
| `min_p` | number | 0.0–1.0 |
| `max_tokens` | integer | 1–128000 |
| `repetition_penalty` | number | 0.5–2.0 |
| `presence_penalty` | number | -2.0–2.0 |
| `frequency_penalty` | number | -2.0–2.0 |
| `seed` | integer | 0–2³¹−1 |

Any other parameter the provider accepts can be added via `+ Add param`. Not all parameters are supported by all providers — check the provider's documentation.

## Configuration

Global config: `~/.pi/agent/model-params.json`
Project override: `.pi/model-params.json` (project wins per model key)

```json
{
  "settings": {
    "applyPresetImmediately": false,
    "debug": true,
    "debugLogPath": "/tmp/pi-sampling.log"
  },
  "anthropic:claude-sonnet-4-20250514": {
    "params": {
      "temperature": 0.7,
      "top_p": 0.9
    },
    "presets": {
      "creative": { "temperature": 1.2, "top_p": 0.95 },
      "code": { "temperature": 0.2, "top_p": 0.5 }
    }
  },
  "openai:gpt-4o": {
    "params": { "temperature": 0.2, "seed": 42 },
    "presets": {}
  }
}
```

- `settings` — global-only, stored under the reserved `settings` key.
- `<provider>:<modelId>` — per-model entry. `params` is the active parameter set; `presets` maps a name to a params object.

The extension only modifies `params`. API keys, base URLs and other config are managed separately.

## Debug logging

When debug logging is enabled, every request's sampling params are appended as a JSON line to the debug log:

```json
{"temperature":0.7,"top_p":0.9,"top_k":40,"min_p":0.1,"presence_penalty":0.2,"frequency_penalty":0.3,"repetition_penalty":1.1,"max_tokens":64000,"seed":12345}
```

The line contains every numeric/boolean field present in the request payload.

## Status line

When the active model has saved params, the footer status line shows them. The display mode is configurable in the settings tab (`Status display`):

| Mode | Example |
| ---- | ------- |
| `names` | `temperature=0.7 top_p=0.9` |
| `icons` | `❄ 0.7 ◉ 0.9` |
| `short` | `t=0.7 tp=0.9` |
| `icons+short` | `❄ t=0.7 ◉ tp=0.9` |

The icon/short-hand (or param name) is highlighted in the theme's accent color; the value is left normal. Unknown params always fall back to `name=value`.

| Param | Icon | Short |
| ----- | ---- | ----- |
| temperature | ❄ | `t` |
| top_p | ◉ | `tp` |
| top_k | ▤ | `tk` |
| min_p | ▽ | `mp` |
| max_tokens | ⬢ | `mt` |
| repetition_penalty | ↻ | `rp` |
| presence_penalty | ✦ | `pp` |
| frequency_penalty | ∿ | `fp` |
| seed | ❖ | `sd` |

## How it works

- On session start and on save, the extension loads the config and registers a `streamSimple` wrapper on each affected provider.
- For models with saved params, the wrapper injects `temperature` via options and merges the rest into the request body. Models without saved params pass through untouched.
- `before_provider_request` appends the sampling params to the debug log when debug logging is enabled.
