// Drives the orchestrator CLI in a bootstrapped project, as the wren mod does: the database initialises, the build
// gate refuses, the architecture interview pauses, resumes and completes in a worktree, and the state mode reaches
// the checkout once the worktree's branch merges.
import { existsSync } from 'node:fs';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { ARCHITECTURE_DECISIONS } from '../template/tools/wren/orchestrator/interviews/architecture.ts';
import type { ProjectKind, StateMode } from '../template/tools/wren/orchestrator/vocabulary.ts';

export type Harness = {
  readonly run: (
    command: readonly string[],
    cwd: string,
    env?: Readonly<Record<string, string>>,
    stdin?: string,
  ) => Promise<{ readonly exitCode: number; readonly output: string }>;
  readonly check: (condition: boolean, message: string, output?: string) => void;
};

const NEXT_QUESTION = /Next question \(architecture\/(?<question>[a-z-]+)\)/u;

const REQUIRED: Readonly<Record<ProjectKind, string>> = {
  greenfield:
    'No build step can start yet. The core step waits for domain, architecture.',
  migration:
    'No build step can start yet. The core step waits for domain, architecture. The prepare-migration step waits for migration.',
};

// The root has no Zod, so this test cannot import the contract in tools/wren/orchestrator/rpc.ts. The CLI parses each request.
type RpcRequest = { readonly action: string } & Readonly<Record<string, unknown>>;

type Answer = {
  readonly isOk: boolean;
  readonly text: string;
  readonly display: { readonly band: string; readonly pane: string };
  readonly brief?: string;
  readonly output: string;
};

const NO_RESPONSE = { isOk: false, text: '', display: { band: '', pane: '' } } as const;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Reads the fields this test checks from the CLI's response line. */
const responseOf = (line: string): Omit<Answer, 'output'> | undefined => {
  const value: unknown = (() => {
    try {
      return JSON.parse(line);
    } catch {
      return undefined;
    }
  })();
  if (!isRecord(value) || !isRecord(value.display)) return undefined;
  const { isOk, text, brief } = value;
  const { band, pane } = value.display;
  if (typeof isOk !== 'boolean' || typeof text !== 'string' || typeof band !== 'string' || typeof pane !== 'string') return undefined;
  return { isOk, text, display: { band, pane }, ...(typeof brief === 'string' ? { brief } : {}) };
};

export const exerciseOrchestrator = async (
  harness: Harness,
  appRoot: string,
  kind: ProjectKind,
  state: StateMode,
): Promise<void> => {
  /** The CLI writes one JSON line to stdout, ahead of anything on stderr. */
  const arca = async (request: RpcRequest): Promise<Answer> => {
    const result = await harness.run(['bun', 'tools/wren/scripts/arca.ts'], appRoot, {}, JSON.stringify(request));
    const response = responseOf(result.output.split('\n')[0] ?? '');
    harness.check(response !== undefined && response.isOk === (result.exitCode === 0), `arca ${request.action} answered no response`, result.output);
    return { ...(response ?? NO_RESPONSE), output: result.output };
  };
  const mustPass = async (request: RpcRequest): Promise<Answer> => {
    const response = await arca(request);
    harness.check(response.isOk, `arca ${request.action} failed`, response.output);
    return response;
  };
  const answer = (question: string, text: string) => mustPass({ action: 'interview.answer', interview: 'architecture', question, answer: text });
  const complete = (cwd: string) => arca({ action: 'interview.complete', interview: 'architecture', cwd });

  const display = await mustPass({ action: 'display' });
  harness.check(existsSync(join(appRoot, '.arca/arca.db')), 'The orchestrator did not create .arca/arca.db', display.output);
  harness.check(display.display.band.startsWith(`arca interviews 0/${kind === 'migration' ? 5 : 4}`), 'The band does not show the interviews', display.output);

  const refused = await arca({ action: 'build.start' });
  harness.check(!refused.isOk && refused.text.includes(REQUIRED[kind]), 'The build gate let the build start before the interviews', refused.output);

  const answerUntilOutputs = async (brief: string): Promise<void> => {
    const question = NEXT_QUESTION.exec(brief)?.groups?.question;
    if (question === undefined) {
      harness.check(brief.includes('Write its outputs'), 'The interview neither asked a question nor asked for its outputs', brief);
      return;
    }
    // A free-text answer is often a Markdown list, so it starts with a dash.
    await answerUntilOutputs((await answer(question, question === 'state-mode' ? state : '- An answer')).text);
  };

  const first = await mustPass({ action: 'interview.change', change: 'start', interview: 'architecture' });
  await answer('state-mode', state);
  await mustPass({ action: 'interview.change', change: 'pause', interview: 'architecture' });
  const resumed = await mustPass({ action: 'interview.change', change: 'resume', interview: 'architecture' });
  harness.check(
    (first.brief ?? '').includes('architecture/state-mode') && (resumed.brief ?? '').includes('architecture/synchronous-operations'),
    'The interview did not resume at its next question',
    resumed.output,
  );
  await answerUntilOutputs(resumed.brief ?? '');

  const primary = await complete(appRoot);
  harness.check(!primary.isOk && primary.text.includes('is the primary checkout'), 'The interview completed in the primary checkout', primary.output);

  const worktreeAppRoot = await enterWorktree(harness, appRoot);
  const early = await complete(worktreeAppRoot);
  harness.check(!early.isOk && early.text.includes('ARCHITECTURE.md still holds'), 'The interview completed with a placeholder in its output', early.output);

  const architecture = join(worktreeAppRoot, 'ARCHITECTURE.md');
  await writeFile(architecture, (await readFile(architecture, 'utf8')).replace(ARCHITECTURE_DECISIONS, `### State mode\n\nThe core uses ${state}.`));
  const completed = await complete(worktreeAppRoot);
  harness.check(completed.isOk && completed.text.includes(`Applied the ${state} state mode`), 'Completing the architecture interview did not apply the state mode', completed.output);
  await mergeWorktree(harness, appRoot, worktreeAppRoot);

  const otherMode = state === 'crud' ? 'event-sourcing' : 'crud';
  for (const path of [`packages/store/${otherMode}.ts`, `packages/gate/${otherMode}.ts`]) {
    harness.check(!existsSync(join(appRoot, path)), `${path} belongs to the other mode but is still in the checkout`);
  }
  const domain = await readFile(join(appRoot, 'DOMAIN.md'), 'utf8');
  harness.check(!domain.includes('<!-- if: '), 'DOMAIN.md still holds a state-mode block');
  harness.check((await mustPass({ action: 'display' })).display.band.includes('architecture complete'), 'The band does not show the complete interview');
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
