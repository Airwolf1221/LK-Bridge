# Progression models

The Skills engine uses versioned rule sets, graph definitions and per-character event ledgers. Its offline operations and views are in `skills/store.ts`. Run `npm run progression:evidence` for the [Gate 1 results](../../docs/progression/gate1-evidence.md) and [rule parity table](../../docs/progression/skills-v1-parity.md).

New Skills ledgers default to `skills-v2`. The Gate 1 corpus remains on `skills-v1`. See the [K5 guide](../../docs/progression/skills-v2.md) for command defaults, racial variants and verification.

After [Gate 1 passed in CI](https://github.com/Airwolf1221/LK-Bridge/actions/runs/46725325607), K3 retired only the superseded Class/Profession and Xiulian **System progression code**. Xiulian continues as a tradition. Its genuine First Pillar and learned qualifications can still establish access under Skills.

Git history preserves the retired implementations. The native block contract tests retain a frozen three-event ledger, including a correction, in `test/fixtures/progression-native-ledger.json`.
