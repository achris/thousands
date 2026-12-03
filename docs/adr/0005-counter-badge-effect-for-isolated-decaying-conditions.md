# Counter-badge PF2e effect for isolated decaying conditions

Worknesh's Chapter 3 **Combat Ruse** debuff (`clumsy 1–4` and `enfeebled 1–4`) is represented as a single dynamically created PF2e `effect` item (`effect-worknesh-combat-ruse`) with a counter badge (`1–4`) and two `inMemoryOnly: true` `GrantItem` rules for `Clumsy` and `Enfeebled` overriding `badge-value` to `@item.badge.value`, rather than calling `actor.increaseCondition` directly.

## Considered Options

- **Call `actor.increaseCondition("clumsy" | "enfeebled", ...)` directly** (as `src/study/academia.ts` does for `doomed` and `drained`): fewer lines of code, but merges ruse penalties into any `clumsy` or `enfeebled` applied by spells or feats during combat, causing turn-end ruse decay to erode non-ruse conditions.
- **Ship the effect item inside the `academia-feats` compendium**: makes the effect browsable in Foundry, but exposes a Book 4 Chapter 3 boss spoiler in the player-facing academia compendium.

## Consequences

- PF2e isolates the ruse's `inMemoryOnly` conditions from other sources of `clumsy` and `enfeebled`, applying the highest active status penalty automatically while turn-end decay (`-1` normal, `-2` after a critical hit) only decrements the effect's counter badge and deletes the effect at `0`.
- The effect builder's `Clumsy` and `Enfeebled` compendium UUIDs and PF2e schema version must be verified against pinned PF2e data in `tests/pf2e-data.test.ts`.
