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
    readonly pullRequests: Map<string, PullRequestState>;
  };

export const createFakes = (
  kind: ProjectKind,
  missing: readonly string[] | undefined = [],
): Fakes => {
  const files = new Map<string, string>();
  const appliedModes: StateMode[] = [];
  const pullRequests = new Map<string, PullRequestState>();
  return {
    store: openStore(':memory:', () => '2026-01-01T00:00:00.000Z'),
    kind,
    files,
    appliedModes,
    pullRequests,
    projectRootOf: (cwd) => `${cwd}/app`,
    readFile: async (path) => files.get(path),
    applyStateMode: async (_root, mode) => {
      appliedModes.push(mode);
      return { changed: ['DOMAIN.md'], removed: ['packages/store/crud.ts'] };
    },
    missingOnMain: async () => missing,
    pullRequestState: async (url) => pullRequests.get(url),
  };
};
