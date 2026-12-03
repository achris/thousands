# Coding Standards

Judgement-call review standards for `thousands`. Skip anything already enforced by ESLint (`no-restricted-globals` in `src/rules/**`), TypeScript (`strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`), or Prettier.

## Scope & Architecture

- **Align with `STRATEGY.md`**: Resist reimplementing standard PF2e subsystems without a campaign-specific reason, narrative prep/journal UI, or hard third-party module dependencies.
- **Preserve the three-layer seam**: Keep campaign rules math and Foundry-free PF2e document source builders pure in `src/rules/`, stateful planning and orchestration in mockable `*Like`-typed modules (`src/<subsystem>/*.ts` excluding `foundry.ts`), and Foundry/DOM/DialogV2 glue thin in `src/*/foundry.ts`.
- **Target current platforms directly**: Write against Foundry VTT 14 and PF2e 8.7+ contracts; omit multi-major compatibility shims for older releases.

## State, Authority & PF2e Contracts

- **Default to GM Apply Cards**: Route state mutations through GM-confirmed **Apply Cards**. Any opt-in auto-apply must live behind an off-by-default GM world setting and remain reversible.
- **Make mutations idempotent and reroll-safe**: Repeating an Apply click must be a no-op, and a native PF2e Hero Point or fortune reroll must cleanly replace the prior applied outcome without stacking deltas or side effects.
- **Verify target actor UUIDs on chat cards**: Check `targetUuid` before trusting `message.actor` when mutating an actor from an Apply Card, because unlinked NPC tokens use synthetic actor UUIDs (`Scene.*.Token.*.Actor.*`) distinct from the base world actor.
- **Prefer sheet-backed state**: Represent canonical character state as bonus feats and PF2e rule elements before adding actor flags; keep world-level settings for genuinely party-wide state (such as **Influence Encounters**).
- **Preserve persisted identifiers**: Do not alter `featIdFromSlug` or rename existing feat slugs or `academia:*` roll options without a migration path, because existing worlds match them by `_id` and slug.
- **Verify every PF2e reference**: Link PF2e spells, items, feats, conditions, and class features by UUID rather than duplicating compendium content, and cover every referenced UUID, slug, trait, action, and schema version in `tests/pf2e-data.test.ts`.

## Hygiene & Safety

- **Respect Paizo Community Use Policy**: Paraphrase mechanics concisely with book and page citations (keeping feat descriptions within `MAX_DESCRIPTION_LENGTH`); never copy adventure prose, stat blocks, or Paizo artwork.
- **Escape rendered HTML**: Pass dynamic strings through `foundry.utils.escapeHTML` whenever interpolating into chat card or dialog HTML.

## Testing

- **Test each layer at its seam**: Cover pure rules math in `tests/rules/`, end-to-end workflows through mockable `*Like` adapters in `tests/*.test.ts`, and compendium/manifest/PF2e-data contracts in `tests/feats.test.ts`, `tests/manifest.test.ts`, and `tests/pf2e-data.test.ts`.

## Deliberate Overrides (Code Review Baseline)

- Compact `// prettier-ignore` lookup tables in `src/rules/` and `src/feats/` are intentional for scannability.
- Minimal local `declare const` Foundry globals in `src/*/foundry.ts` are intentional per ADR-0002 (no `fvtt-types` dependency).
