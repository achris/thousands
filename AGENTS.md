## Project pointers

- **Scope & product guardrails**: Read `STRATEGY.md` when scoping features, triaging issues, or reviewing specs.
- **Review standards**: Read `CODING_STANDARDS.md` during `/code-review` or when adding workflows, feats, or adapters.
- **Build & test gotcha**: `npm test` runs `vite build` (compiling TypeScript compendium generators into `dist/packs/*` LevelDB packs) and verifies PF2e contracts against `pf2e-<ver>-json-assets.zip` cached in `$PF2E_DATA_DIR`. Run `npm run check` for lint, typecheck, and tests together.

## Agent skills

### Issue tracker

Issues and specs are tracked in GitHub Issues (`achris/thousands`, via `gh`). See `docs/agents/issue-tracker.md`.

### Triage labels

Uses the five default canonical triage labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout (`GLOSSARY.md` and `docs/adr/` at the repo root). See `docs/agents/domain.md`.
