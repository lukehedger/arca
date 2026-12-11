// The orchestrator's dependencies for the command tests, over an in-memory store.
import type {
  BuildDeps,
  PullRequestState,
} from '../orchestrator/build-commands.ts';
import type { InterviewDeps } from '../orchestrator/interview-commands.ts';
import { openStore } from '../orchestrator/store.ts';
import type { ProjectKind, StateMode } from '../orchestrator/vocabulary.ts';

export type Fakes = InterviewDeps &
  BuildDeps & {
    readonly files: Map<string, string>;
    readonly appliedModes: StateMode[];
    /** Each check the orchestrator ran, such as `lint before` or `types after` the state mode. */
    readonly checks: string[];
    /** The checks that fail, named as in `checks`. */
    readonly failingChecks: Set<string>;
    readonly pullRequests: Map<string, PullRequestState>;
    /** The files on origin/main, relative to the project root. */
    readonly main: Map<string, string>;
    readonly stateBlocks: string[];
    readonly origin: { isReachable: boolean };
  };

/** The primary checkout. Every other directory is a linked worktree. */
export const PRIMARY = '/primary';

export const createFakes = (kind: ProjectKind): Fakes => {
  const files = new Map<string, string>();
  const appliedModes: StateMode[] = [];
  const checks: string[] = [];
  const failingChecks = new Set<string>();
  const pullRequests = new Map<string, PullRequestState>();
  const main = new Map<string, string>();
  const stateBlocks: string[] = [];
  const origin = { isReachable: true };
  return {
    store: openStore(':memory:', () => '2026-01-01T00:00:00.000Z'),
    kind,
    files,
    appliedModes,
    checks,
    failingChecks,
    pullRequests,
    main,
    stateBlocks,
    origin,
    projectRootOf: (cwd) => `${cwd}/app`,
    isLinkedWorktree: (cwd) => cwd !== PRIMARY,
    readFile: async (path) => files.get(path),
    readBase: async (_root, path) => main.get(path),
    applyStateMode: async (_root, mode) => {
      appliedModes.push(mode);
      return { changed: ['DOMAIN.md'], removed: ['packages/store/crud.ts'] };
    },
    runScript: async (_root, script) => {
      const check = `${script} ${appliedModes.length === 0 ? 'before' : 'after'}`;
      checks.push(check);
      return failingChecks.has(check)
        ? { exitCode: 1, output: `${check} failed` }
        : { exitCode: 0, output: '' };
    },
    fetchMain: async () => origin.isReachable,
    readMain: async (path) => main.get(path),
    stateBlocksOnMain: async () => stateBlocks,
    pullRequestState: async (url) => pullRequests.get(url),
  };
};
