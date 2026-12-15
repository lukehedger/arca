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

## Interviews and build

The wren plugin runs the arca orchestrator. It records five interviews and a build plan in `.arca/arca.db`, a SQLite file in the primary checkout that every worktree shares. The band above the prompt shows the progress. `/arca` opens the detail in a pane.

| Interview      | Writes                                                 |
| -------------- | ------------------------------------------------------ |
| `domain`       | `DOMAIN.md`                                            |
| `architecture` | `ARCHITECTURE.md` with the state mode it chose          |
| `ticketing`    | `.claude/skills/tickets/SKILL.md`                      |
| `sdlc`         | `CONTRIBUTING.md` and `AGENTS.md`                      |
| `migration`    | `docs/migration-plan.md`, `docs/parity-tests.md`       |

Only a migration needs the `migration` interview. Run `/interview start <interview>` in any order. `/interview pause`, `/interview resume` and `/interview redo` stop an interview, continue it at its next unanswered question or start it again. Each interview writes its outputs and completes in a worktree, so the state mode never changes your own checkout. Merge the outputs to `main`.

Each build step waits only for the interviews it reads: `core` waits for `domain` and `architecture`, `shell` waits for `domain` and `architecture` (plus `migration` for a migration), `infra` waits for `architecture`, `pipelines` waits for `sdlc` and `prepare-migration` waits for `migration`. `/build start` refuses until at least one starting step has its required interviews complete and their outputs on `origin/main`. Before spawning a step, the orchestrator checks `origin/main` for its required outputs. An output that still holds a placeholder or the version from before its interview fails. A state-mode block fails any step that requires `architecture`. When `ticketing` is complete, `/build start` offers one ticket per step through the tickets skill and waits for your answer before spawning steps. Each step then runs as a wren session in its own worktree and opens a pull request. The orchestrator claims a step in `.arca/arca.db` before it starts the session, so two Claude Code sessions never start the same step. A step is ready once its required interviews are on `origin/main` and the pull requests of the steps it depends on merge.

Every two minutes the plugin checks each pull request in review. When one merges, the band marks the next step ready. `/build` starts it, unless `/build auto on` has the plugin start each ready step itself. The check runs only while a pull request is in review or, with auto-advance on, while a step is ready.

| Command                       | Does                                                                                                                       |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `/build`                      | Checks the pull requests in review and starts the ready steps.                                                             |
| `/build retry <step>`         | Runs a failed step again.                                                                                                  |
| `/build address <step>`       | Starts a session on the open pull request of a step in review. It answers the review comments and pushes to the same branch, in the fork for a pull request from a fork. If the session stops without a push, the pane shows why. |
| `/build redo <step>`          | Runs a complete or skipped step again from `origin/main`, to refine what merged. It names the later steps that built on it.   |
| `/build skip <step> <reason>` | Marks a step that a person built, so the steps that depend on it can start.                                                 |
| `/build merged <step>`        | Completes a step whose merge the plugin cannot see.                                                                        |
| `/build auto on\|off`         | Starts each ready step without `/build`, or waits for `/build` again. It is off by default.                                 |

## Commands

| Command        | Does                                                                        |
| -------------- | --------------------------------------------------------------------------- |
| `bun verify`   | Runs lint and format, the type check, the fitness functions and unit tests. |
| `bun mutation` | Runs the mutation tests on `core/`.                                         |

## Worktrees

wren makes every change in a Claude Code worktree, so your own checkout stays as you left it. The wren plugin in `tools/wren/` refuses changes in the primary checkout until wren calls `EnterWorktree`. Before each new worktree, the plugin fetches `origin/main`, so the worktree starts from the latest code. Push `main` to `origin` before the first session. If the fetch fails, the plugin refuses the worktree.

Claude Code creates each worktree in `.claude/worktrees/` and offers to keep or remove it when the session ends. To copy gitignored files such as `.env` into each new worktree, list them in `.worktreeinclude`. The file uses `.gitignore` syntax. Run `/plugin` to check that the wren plugin is enabled. If it is not, restart Claude Code once.

## Shell commands

The wren plugin refuses destructive Git and file commands, such as a force push or `git reset --hard`. It asks you before a recursive removal, `sudo`, `chmod 777` or a recursive `chown`. It refuses every AWS CLI call outside the read-only list in the `aws` skill.

## Layout

| Directory   | Holds                                                                   |
| ----------- | ----------------------------------------------------------------------- |
| `core/`     | The functional core: state, transitions and domain rules                |
| `packages/` | The boundary around the core: schema, gate, store, errors and telemetry |
| `tools/`    | The fitness functions, the status line and the wren plugin              |
| `docs/`     | Strategy documents                                                      |

The shell adds `api/`, `async/` and `infra/` when it first needs them. [ARCHITECTURE.md](ARCHITECTURE.md) sets what each one holds.

## Documents

- [DOMAIN.md](DOMAIN.md) defines the domain model: its language, statuses, transitions and invariants.
- [ARCHITECTURE.md](ARCHITECTURE.md) defines where the code lives, how it runs and the anti-patterns each check catches.
- [docs/correctness-strategy.md](docs/correctness-strategy.md) lists each check and what it proves.
- [docs/fitness-functions.md](docs/fitness-functions.md) lists the fitness functions and says how to add one.
- [CLAUDE.md](CLAUDE.md) holds the instructions for coding agents.
