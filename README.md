# arca

architecting for agents on aws

## about

arca is based on the premise that software must be deliberately architected to fully realise the development lifecycle automation that agents make possible. Safe, minimal-interaction automation is only possible if agents can act with self-verification and near-determinism.

arca packages an agent-optimised architecture as an opinionated scaffold for deployment to AWS.

You can point Claude Code at arca to build your own coding assistants on an architecture they'll love.

## run

Open Claude Code in your project directory and paste:

```
Bootstrap this project with arca: clone https://github.com/lukehedger/arca to a temporary directory and follow its CLAUDE.md.
```

arca helps you complete `DOMAIN.md` based on your domain. wren, the coding agent, builds the core and shell of your application based on `ARCHITECTURE.md`.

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

- skill to read and write jira tickets
- integrate with internal model gateway
- support for agents other than Claude Code
