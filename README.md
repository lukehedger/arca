# arca

architecting for agents on aws

## about

arca is based on the premise that software must be deliberately architected to fully realise the development lifecycle automation that agents make possible. Safe, minimal-interaction automation is only possible if agents can act with self-verification and near-determinism.

arca packages an agent-optimised architecture as an opinionated scaffold for deployment to AWS. It is an interview-driven orchestrator: a set of durable interviews records your decisions and writes the documents agents work from, then a build plan runs wren sessions that build the project from them.

You can point Claude Code at arca to build your own coding assistants on an architecture they'll love.

## run

Open Claude Code in your project directory and paste:

```
Bootstrap this project with arca: clone https://github.com/lukehedger/arca to a temporary directory and follow its CLAUDE.md.
```

Bootstrap asks four questions: new project or migration, the directory for a migration, the project name and the owner of the rules files. It copies the template, installs it and verifies it. Every other decision belongs to an interview.

## interviews

Open Claude Code in the new project and run `/interview start <interview>`. Complete the interviews in any order. Each one has a versioned script of questions. An answer can decide which later questions apply, such as the Jira questions after the team picks Jira. Each confirmed answer is recorded in `.arca/arca.db`, a SQLite file every worktree shares, so an interview survives a restart. `/interview pause` stops one, `/interview resume` continues it at its next unanswered question and `/interview redo` starts it again and writes its outputs again.

| Interview      | Agrees                                                                           | Writes                                                      |
| -------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `domain`       | the ubiquitous language, the data model, the lifecycle and the invariants        | `DOMAIN.md`                                                 |
| `architecture` | event sourcing or CRUD, the synchronous and asynchronous flows and AWS decisions | `ARCHITECTURE.md` without the state mode it did not choose      |
| `ticketing`    | GitHub issues or Jira with the shape of every ticket                             | `.claude/skills/tickets/SKILL.md`                           |
| `sdlc`         | branches, reviews, checks, environments, approvals and what agents may do        | `CONTRIBUTING.md` and `AGENTS.md`                           |
| `migration`    | the assessment, the traffic shift, the data movement and the parity scope        | `docs/migration-plan.md` and `docs/parity-tests.md`         |

A greenfield project skips the `migration` interview. An interview completes only in a worktree, once its outputs exist with every placeholder filled. The band above the prompt shows the progress. `/arca` opens the detail.

## build

Each build step waits only for the interviews it reads. `/build start` refuses until at least one starting step (`core` or `prepare-migration`) has its required interviews complete and merged on `origin/main`. On `origin/main`, each required output must hold no placeholder and must differ from the version its interview replaced. Steps that require `architecture` also require no state-mode block to remain on `origin/main`. When `ticketing` is complete, `/build start` offers one ticket per build step through the tickets skill. No step starts until the offer is answered. It runs each step as a wren session in its own worktree from `origin/main`:

1. **Build core** from `DOMAIN.md` (requires `domain` and `architecture`).
2. **Build shell**: the handlers, the gate bindings and the store, plus the routing config for a migration (requires `domain` and `architecture`, plus `migration` for a migration).
3. **Build infra**: the stack and its constructs (requires `architecture`).
4. **Build pipelines** from `CONTRIBUTING.md`, including dependency updates (requires `sdlc`).
5. **Prepare migration**, for a migration only: a behaviour catalogue that gives each observable behaviour of the previous implementation its inputs, outputs, side effects and the parity test that pins it. It adds a characterisation test for each one (requires `migration`).

Each session verifies its work, opens a pull request with auto-merge and reports back to the orchestrator. A step starts once its required interviews are merged on `origin/main` and the pull requests of its dependencies merge: shell after core, infra after shell and pipelines after infra. A migration's shell also waits for the behaviour catalogue. A step whose session stops without a report fails. `/build retry <step>` runs it again.

## architecture

arca scaffolds the functional core and the boundary around it, because that is the part teams struggle with and must get right. The template holds:

- the core: `assert` and `unreachable` for negative-space assertions, the vocabulary that ties the code to `DOMAIN.md` and the `invariant` helper for property tests
- the gate that runs a decider for event sourcing, or a guard for CRUD, as load, decide and persist
- the store contract with an in-memory implementation and a contract suite that every implementation passes
- the schema assertion that ties each command schema to the core's command type
- the errors package and the telemetry package, which wraps a Lambda handler for any trigger in one wide event
- `ARCHITECTURE.md`, `DOMAIN.md`, the correctness strategy, the fitness function guide and the TypeScript, code quality and CDK guides

The shell's entry points and infrastructure are left to your team and its agents. `ARCHITECTURE.md` and the CDK guide set the decisions they follow. The stack is TypeScript on Node.js, Lambda, DynamoDB and CDK, with Bun, oxc and Turbo for tooling.

The architectural framework is preserved via executable fitness functions, such as dependency rules that fail CI when a layer reaches past its neighbour, a lint that bans I/O and unchecked data in core/, a lint that fails a file too long to read in full, a check that DOMAIN.md and the code use the same names, a property test for every invariant and mutation tests on the core. Each new rule becomes a check.

## agent

wren is the coding agent for every task, named after the architect Christopher Wren. Opus 5.5 high.

- `/ship` command - opens a pull request with auto-merge enabled, then addresses review comments and failed checks until it is clean.
- `/interview`, `/build` and `/arca` commands - the orchestrator above, with a progress band and pane
- Worktree isolation
- Permission guards
- Status line - built-in agent status line showing model, effort, context used, cache hit rate, branch and worktree.

## problems

The top 3 common mistakes that make codebases unmaintainable as they scale over time:

1. **Business logic tangled with I/O.** Domain rules get spread across handlers, ORM calls and SDK clients, so nothing can be tested without mocking the world.
2. **No enforced boundaries between modules.** Any module can import any other, so every change risks touching everything. The database becomes the real integration layer: any service can query any table, so a schema change breaks unknown code.
3. **Implicit invariants.** The rules that must always hold live in people's heads or in scattered `if` statements, so state quietly drifts into impossible combinations.

## migration

If you are migrating from an existing architecture to arca then your first step is ask your agents to plan the migration. This typically involves creating a folder in your codebase to isolate the arca version of your application, building until you reach 100% feature parity and deciding on a traffic-shifting strategy.

As part of the migration plan, the agent can perform an assessment of your current architecture vs the target across the following aspects:

- Architecture and codebase structure
- AWS service sprawl
- Test quality and coverage
- CI checks
- Delivery pipeline
- Tooling
- Documentation and agentic guides

## extending

arca can be extended to bundle your org's standards and tools. Just fork it and get your agent to extend with things like:

- an interview for an org standard, as a script in `template/tools/wren/orchestrator/interviews/`
- integrate with internal model gateway
- support for agents other than Claude Code
