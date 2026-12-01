# Sheet-backed state over a separate module database

Canonical character academia state lives on the PF2e character sheet as owned bonus feats (identified by `academia:*` roll options and `system.slug`) rather than in a parallel module store; actor flags (`flags.thousands.study`, `befriend`, `promote`) hold only transient flags, notes, and applied-record history. Party-wide Influence state lives in a hidden GM world setting (`influenceState`) because Influence tracks shared party progress with campaign figures rather than per-character sheets.

## Considered Options

- **Store all academia levels and ranks in actor flags**: simpler reads and writes, but duplicates state already visible on the sheet and forces manual synchronization with PF2e rule elements.
- **Custom journal or world-level module database**: decouples state from PF2e actors, but breaks sheet visibility, native PF2e rule-element automation, and character export/import.

## Consequences

- Reading a character's branch levels and rank scans owned items against `ACADEMIA_FEATS` slugs; existing feat slugs and `academia:*` roll options are part of the persisted data contract and must not be renamed casually.
