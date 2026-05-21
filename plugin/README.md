# Oura Ring to Roam

V1 developer build. Source is split for tests, then bundled into `extension.js` for Roam's developer loader.
For the data-shape and visualization rationale, read
`../08-visualization-data-shape.md`.

## What it does
- Adds a settings panel for the Oura PAT, store page, sync interval, one-time backfill window, DNP embeds, and optional metric groups.
- Adds command palette entries: **Oura: Sync now**, **Oura: Backfill from date**, and **Oura: Open Oura page**.
- Adds slash commands: `/oura today`, `/oura yesterday`, `/oura sleep`, and `/oura callout`.
- Registers the `[!oura]` callout type when enabled.
- Injects bundled CSS at runtime and also ships `extension.css`; users can still override everything from `roam/css`.
- Fetches core Oura data plus optional heart rate, SpO2, stress, resilience, cardiovascular age, and VO2 max via Roam's native CORS proxy. Recurring sync stays small; first sync/backfill defaults to 365 days, can import up to 3650 days, and fetches in 30-day API chunks.
- Writes per-day blocks to the configured `[[Oura Ring]]` page with Sleep, Readiness, Activity, Vitals, My Health, Workouts, and Tags sections.
- Keeps Daily Notes Roam-native: it drops a bare embed of each day's `Daily summary` block only when that Daily Note already exists. It does not silently create missing Daily Notes.
- Preserves the day root UID on re-sync and reconciles known child blocks instead of recreating a new day root.
- Emits source blocks for visual components, including summary rows, sleep-stage strings, HR/HRV series blocks, weekly trend rows, temperature deviation rows, and oxygen status rows.
- Mounts disposable inline visuals over those source blocks: the sleep-first Daily Report, sleep-stage strips, weekly sleep/recovery review, contributor bars, overnight HR/HRV ranges, daytime heart-rate ranges, temperature deviation bars, oxygen badges, and activity-load bars.
- Keeps visual data in editable Roam blocks first; the component layer is presentation only.

## Roam-native shape
- Canonical history lives under `[[Oura Ring]]`.
- Existing Daily Notes receive a bare `{{[[embed]]: ((daily-summary-uid))}}`.
- Queryable values are deliberately limited to headline attributes such as `Sleep Score::`, `In bed at::`, `Out of bed at::`, `Readiness Score::`, `Activity Score::`, `HRV::`, `Resting HR::`, and `Steps::`.
- Native query/table components are best treated as user-authored analysis views over those attributes, not as the plugin's storage format.
- Visual components follow Oura's metric grammar without cloning the mobile app: sleep gets the dominant hypnogram, readiness gets range/baseline context, activity becomes progress/load, and weekly review shows sleep timing plus recovery trends over editable Roam source blocks.

Example user-authored queries:

```text
{{[[query]]: {and: [[Sleep Score]] [[Oura Ring]]}}}
{{[[query]]: {and: [[Readiness Score]] [[Oura Ring]]}}}
{{[[query]]: {and: [[HRV]] [[Oura Ring]]}}}
```

## Setup
1. Generate an Oura Personal Access Token at https://cloud.ouraring.com/personal-access-tokens.
2. Open extension settings in Roam, paste token.
3. Cmd+P -> **Oura: Sync now**.

## Iteration
Run the local dev server from the repository root:

```sh
node scripts/serve-plugin.mjs
```

Load `http://127.0.0.1:8765/` in Roam Depot developer extensions. Reload after editing plugin files with `Ctrl+D Ctrl+R` in Roam.

Run checks:

```sh
npm run check
```

After editing [extension.source.js](extension.source.js) or [oura-core.js](oura-core.js), run:

```sh
npm run build
```
