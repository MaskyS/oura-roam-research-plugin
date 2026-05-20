# Oura Ring to Roam

Roam Depot extension that syncs Oura Ring data into a Roam graph as editable, queryable blocks with compact visual summaries.

## What It Does

- Syncs Sleep, Readiness, Activity, Vitals, My Health, Workouts, and Tags from the Oura API.
- Stores canonical history under a configurable `[[Oura Ring]]` page, one Roam day root per Oura day.
- Adds existing Daily Notes embeds for each day's `Daily summary` block without creating missing Daily Notes.
- Renders disposable visual components over Roam source blocks: daily sleep-first cards, hypnograms, contributor bars, HR/HRV trends, activity load, temperature, oxygen, stress, and weekly review.
- Keeps headline metrics queryable as Roam attributes such as `Sleep Score::`, `In bed at::`, `Out of bed at::`, `Readiness Score::`, `Activity Score::`, `HRV::`, `Resting HR::`, and `Steps::`.

## Setup

1. Generate an Oura Personal Access Token at <https://cloud.ouraring.com/personal-access-tokens>.
2. In Roam, open **Roam Depot -> Extension Settings -> Oura Ring**.
3. Paste the token and choose your sync/backfill settings.
4. Run **Oura: Sync now** from the command palette.

The token is stored in Roam's extension settings for this graph. It is sent only to Oura through Roam's native CORS proxy when syncing.

## Commands

- **Oura: Sync now** fetches the configured window and reconciles the Oura page.
- **Oura: Open Oura page** opens the canonical store page.
- Slash commands: `/oura today`, `/oura yesterday`, `/oura sleep`, and `/oura callout`.

## Development

Source lives under `plugin/`:

- `plugin/extension.source.js` is the extension entry source.
- `plugin/oura-core.js` contains pure data and rendering helpers used by tests.
- `plugin/extension.css` is bundled into `extension.js` and also shipped as `extension.css`.
- `plugin/extension.js` is generated.

Run checks from the repository root:

```sh
npm run check
```

Serve for Roam developer extensions:

```sh
node scripts/serve-plugin.mjs
```

Load `http://127.0.0.1:8765/` in Roam Depot developer extensions. After edits, run `npm run check` and reload the developer extension with `Ctrl+D Ctrl+R`.

For Roam Depot packaging, `build.sh` builds the extension and copies `extension.js`, `extension.css`, `README.md`, and `CHANGELOG.md` to the repository root.
