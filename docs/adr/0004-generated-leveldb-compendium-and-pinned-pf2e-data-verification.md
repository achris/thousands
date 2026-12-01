# Generated LevelDB compendium and pinned PF2e data verification

The `academia-feats` compendium pack is generated from TypeScript (`src/feats/index.ts`) into a ClassicLevel LevelDB database during `vite build` (`vite.config.ts`) using deterministic FNV-1a `_id`s derived from each feat's slug. `tests/pf2e-data.test.ts` downloads and caches the pinned PF2e release's `json-assets.zip` (matching `module.json`'s minimum PF2e version) and verifies every referenced compendium UUID, slug, schema version, action, and trait in CI.

## Considered Options

- **Commit static JSON/LevelDB pack files edited in Foundry**: familiar to Foundry authors, but drifts out of sync with rules constants and makes code review of compendium changes noisy.
- **Generate random Foundry IDs at build time**: simpler generator, but breaks compendium UUID links in existing worlds on every rebuild.

## Consequences

- `featIdFromSlug` is a stability contract: changing its hash algorithm or renaming an existing feat slug breaks existing compendium references.
- Running `npm test` triggers `vite build` (in `tests/manifest.test.ts`) and requires network access once per PF2e version unless `PF2E_DATA_DIR` already holds `pf2e-<ver>-json-assets.zip`.
