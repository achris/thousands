# GM Apply cards with idempotent, reroll-safe records

Every state mutation defaults to posting a GM-confirmed Apply chat card rather than mutating actors or world state directly on roll; any opt-in automation that skips manual prompts or Apply clicks lives behind off-by-default GM world settings. Rolls encode a unique action ID in PF2e `extraRollOptions` and applied outcomes persist keyed records by that ID (with `base` + ordered `history` replay for Influence and derived `siteTally` for Practical Research sites) so re-clicking Apply is a no-op and native PF2e Hero Point or fortune rerolls cleanly replace the prior result instead of stacking deltas.

## Considered Options

- **Mutate state immediately inside `createChatMessage` or roll callbacks**: fewer clicks, but removes GM veto power over table rulings and corrupts state when a player rerolls a check with a Hero Point.
- **Track only the latest total without keyed records**: simpler flags, but cannot distinguish a repeat Apply click from a new roll or undo a rerolled outcome's side effects (such as cross-track Nkiruka IP awards or Osibu Treasure Points).

## Consequences

- New workflows that mutate state must carry a stable action ID across roll and reroll messages and define how an applied record is replaced cleanly on reroll.
