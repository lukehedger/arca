# <Project>

<!-- One paragraph: what the system does and who depends on it. Use the same paragraph as CLAUDE.md. -->

<!-- if: migration -->
This directory holds the new implementation. The previous implementation is everything outside it. Run every command below from `<app-dir>/`.

<!-- end -->
## Start

Install the Bun version that `packageManager` in `package.json` names. Then install the dependencies and run the checks:

```sh
bun install
bun verify
```

## Layout

| Directory   | Holds                                                                   |
| ----------- | ----------------------------------------------------------------------- |
| `core/`     | The functional core: state, transitions and domain rules                |
| `packages/` | The boundary around the core: schema, gate, store, errors and telemetry |
| `tools/`    | The fitness functions, the status line and the wren plugin              |
| `docs/`     | Strategy documents                                                      |

The shell adds `api/`, `async/` and `infra/` when it first needs them.

## Documents

- [DOMAIN.md](DOMAIN.md) defines the domain model: its language, statuses, transitions and invariants.
- [ARCHITECTURE.md](ARCHITECTURE.md) defines where the code lives, how it runs and the anti-patterns each check catches.
- [docs/correctness-strategy.md](docs/correctness-strategy.md) lists each check and what it proves.
- [docs/fitness-functions.md](docs/fitness-functions.md) lists the fitness functions and says how to add one.
- [CLAUDE.md](CLAUDE.md) holds the instructions for coding agents.
