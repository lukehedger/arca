// Drives the orchestrator CLI in a bootstrapped project, as the wren mod does: the database initialises, the build
// gate refuses, the architecture interview pauses, resumes and completes in a worktree, and the state mode reaches
// the checkout once the worktree's branch merges.
import { existsSync } from 'node:fs';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { ARCHITECTURE_DECISIONS } from '../template/tools/wren/orchestrator/interviews/architecture.ts';
import type { ProjectKind, StateMode } from '../template/tools/wren/orchestrator/vocabulary.ts';

export type Harness = {
  readonly run: (command: readonly string[], cwd: string) => Promise<{ readonly exitCode: number; readonly output: string }>;
  readonly check: (condition: boolean, message: string, output?: string) => void;
};

const NEXT_QUESTION = /Next question \(architecture\/(?<question>[a-z-]+)\)/u;

const REQUIRED: Readonly<Record<ProjectKind, string>> = {
  greenfield:
    'No build step can start yet. The core step waits for domain, architecture.',
  migration:
    'No build step can start yet. The core step waits for domain, architecture. The prepare-migration step waits for migration.',
};

export const exerciseOrchestrator = async (
  harness: Harness,
  appRoot: string,
  kind: ProjectKind,
  state: StateMode,
): Promise<void> => {
  const arca = (...args: readonly string[]) => harness.run(['bun', 'tools/wren/scripts/arca.ts', ...args], appRoot);
  const mustPass = async (...args: readonly string[]): Promise<string> => {
    const result = await arca(...args);
    harness.check(result.exitCode === 0, `arca ${args.join(' ')} failed`, result.output);
    return result.output;
  };

  const display = await mustPass('display');
  harness.check(existsSync(join(appRoot, '.arca/arca.db')), 'The orchestrator did not create .arca/arca.db', display);
  harness.check(display.includes(`"band":"arca interviews 0/${kind === 'migration' ? 5 : 4}`), 'The band does not show the interviews', display);

  const refused = await arca('build', 'start');
  harness.check(refused.exitCode !== 0 && refused.output.includes(REQUIRED[kind]), 'The build gate let the build start before the interviews', refused.output);

  const answerUntilOutputs = async (output: string): Promise<void> => {
    const question = NEXT_QUESTION.exec(output)?.groups?.question;
    if (question === undefined) {
      harness.check(output.includes('Write its outputs'), 'The interview neither asked a question nor asked for its outputs', output);
      return;
    }
    // A free-text answer is often a Markdown list, so it starts with a dash.
    const answer = question === 'state-mode' ? state : '- An answer';
    await answerUntilOutputs(await mustPass('interview', 'answer', 'architecture', question, `--answer=${answer}`));
  };

  const first = await mustPass('interview', 'start', 'architecture');
  await mustPass('interview', 'answer', 'architecture', 'state-mode', '--answer', state);
  await mustPass('interview', 'pause', 'architecture');
  const resumed = await mustPass('interview', 'resume', 'architecture');
  harness.check(first.includes('architecture/state-mode') && resumed.includes('architecture/synchronous-operations'), 'The interview did not resume at its next question', resumed);
  await answerUntilOutputs(resumed);

  const primary = await arca('interview', 'complete', 'architecture', `--cwd=${appRoot}`);
  harness.check(primary.exitCode !== 0 && primary.output.includes('is the primary checkout'), 'The interview completed in the primary checkout', primary.output);

  const worktreeAppRoot = await enterWorktree(harness, appRoot);
  const early = await arca('interview', 'complete', 'architecture', `--cwd=${worktreeAppRoot}`);
  harness.check(early.exitCode !== 0 && early.output.includes('ARCHITECTURE.md still holds'), 'The interview completed with a placeholder in its output', early.output);

  const architecture = join(worktreeAppRoot, 'ARCHITECTURE.md');
  await writeFile(architecture, (await readFile(architecture, 'utf8')).replace(ARCHITECTURE_DECISIONS, `### State mode\n\nThe core uses ${state}.`));
  const completed = await mustPass('interview', 'complete', 'architecture', `--cwd=${worktreeAppRoot}`);
  harness.check(completed.includes(`Applied the ${state} state mode`), 'Completing the architecture interview did not apply the state mode', completed);
  await mergeWorktree(harness, appRoot, worktreeAppRoot);

  const otherMode = state === 'crud' ? 'event-sourcing' : 'crud';
  for (const path of [`packages/store/${otherMode}.ts`, `packages/gate/${otherMode}.ts`]) {
    harness.check(!existsSync(join(appRoot, path)), `${path} belongs to the other mode but is still in the checkout`);
  }
  const domain = await readFile(join(appRoot, 'DOMAIN.md'), 'utf8');
  harness.check(!domain.includes('<!-- if: '), 'DOMAIN.md still holds a state-mode block');
  harness.check((await mustPass('display')).includes('architecture complete'), 'The band does not show the complete interview');
};

const WORKTREE_BRANCH = 'arca-architecture';

const git = async (harness: Harness, cwd: string, ...args: readonly string[]): Promise<string> => {
  const result = await harness.run(['git', '-c', 'user.name=arca', '-c', 'user.email=arca@example.com', ...args], cwd);
  harness.check(result.exitCode === 0, `git ${args.join(' ')} failed`, result.output);
  return result.output.trim();
};

/** Commits the copy and checks it out in a linked worktree beside the repository, so no check scans it. Answers the worktree's app root. */
const enterWorktree = async (harness: Harness, appRoot: string): Promise<string> => {
  const root = await git(harness, appRoot, 'rev-parse', '--show-toplevel');
  await git(harness, root, 'add', '--all');
  await git(harness, root, 'commit', '--quiet', '--message', 'Bootstrap');
  const worktree = `${root}-${WORKTREE_BRANCH}`;
  await git(harness, root, 'worktree', 'add', '--quiet', '-b', WORKTREE_BRANCH, worktree);
  // Git answers the real path, such as /private/var on macOS, so the app root must be real too.
  const worktreeAppRoot = join(worktree, relative(root, await realpath(appRoot)));
  const installed = await harness.run(['bun', 'install'], worktreeAppRoot);
  harness.check(installed.exitCode === 0, 'bun install failed in the worktree', installed.output);
  return worktreeAppRoot;
};

/** Merges the worktree's outputs into the primary checkout, as their pull request would, and removes the worktree. */
const mergeWorktree = async (harness: Harness, appRoot: string, worktreeAppRoot: string): Promise<void> => {
  const worktree = await git(harness, worktreeAppRoot, 'rev-parse', '--show-toplevel');
  await git(harness, worktree, 'add', '--all');
  await git(harness, worktree, 'commit', '--quiet', '--message', 'Complete the architecture interview');
  await git(harness, appRoot, 'merge', '--quiet', '--ff-only', WORKTREE_BRANCH);
  await git(harness, appRoot, 'worktree', 'remove', '--force', worktree);
};
