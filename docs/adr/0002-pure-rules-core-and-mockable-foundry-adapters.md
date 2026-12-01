# Pure rules core and mockable Foundry adapters

Campaign rules math lives in `src/rules/` with zero references to Foundry or PF2e globals (enforced by ESLint `no-restricted-globals`). Stateful workflow orchestration lives in structural `*Like`-typed modules (`academia.ts`, `promote.ts`, `roll.ts`, `chat.ts`, `tracker.ts`), while Foundry runtime hooks, dialogs, and chat APIs stay isolated in thin `src/*/foundry.ts` adapters using minimal local `declare const` stubs rather than third-party Foundry type packages.

## Considered Options

- **Depend on `fvtt-types` and couple workflows to Foundry classes**: gives full upstream typings, but drags Foundry/PF2e runtime assumptions into tests and frequently lags behind current Foundry 14 / PF2e 8.7 releases.
- **Test inside a live Foundry VTT instance**: exercises real VTT internals, but prevents fast, deterministic CI runs in bare Node.

## Consequences

- Every rule and end-to-end workflow runs under bare-Node Vitest in seconds.
- Foundry runtime contracts (dialog markup, hook signatures, flag shapes) are defined locally in `foundry.ts` adapters and must be kept aligned with current Foundry 14 / PF2e 8.7 APIs when upgrading.
