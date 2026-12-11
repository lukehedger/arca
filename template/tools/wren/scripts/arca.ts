// The orchestrator CLI. The Claude Code mod runs it for every command and tool, and prints what it prints.
// Usage: bun tools/wren/scripts/arca.ts <display | interview <action> ... | build <action> ...>
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { hasBlocks } from '../orchestrator/blocks.ts';
import {
  type BuildDeps,
  confirmMerge,
  listRunnable,
  markStarted,
  type PullRequestState,
  recordReport,
  recordSessionEnd,
  recordTicket,
  reconcile,
  retry,
  runBuild,
  showDisplay,
  startBuild,
  syncReviews,
} from '../orchestrator/build-commands.ts';
import {
  type CheckScript,
  changeInterview,
  finishInterview,
  type InterviewDeps,
  recordAnswer,
  type Result,
  refusal,
  type ScriptRun,
} from '../orchestrator/interview-commands.ts';
import { locate } from '../orchestrator/locate.ts';
import { PROJECT_KIND } from '../orchestrator/project.ts';
import { applyStateMode } from '../orchestrator/state-mode.ts';
import { openStore } from '../orchestrator/store.ts';
import { parseInterviewId, parseStepId } from '../orchestrator/vocabulary.ts';

class UsageError extends Error {}

const fail = (message: string): never => {
  throw new UsageError(message);
};

const PROJECT_ROOT = resolve(import.meta.dirname, '../../..');

const OPTIONS = {
  agent: { type: 'string' },
  answer: { type: 'string' },
  cwd: { type: 'string' },
  live: { type: 'string', default: '' },
  outcome: { type: 'string' },
  'pull-request': { type: 'string' },
  reason: { type: 'string' },
  summary: { type: 'string', default: '' },
  ticket: { type: 'string' },
} as const;

/** A value that starts with a dash, such as a Markdown list, parses only as `--option=value`. */
const parseCommandLine = () => {
  try {
    return parseArgs({ allowPositionals: true, options: OPTIONS });
  } catch (error: unknown) {
    throw new UsageError(
      error instanceof Error ? error.message : 'The arguments do not parse.',
    );
  }
};

type CommandLine = ReturnType<typeof parseCommandLine>;

const run = (
  command: readonly string[],
  cwd: string,
): { readonly exitCode: number; readonly stdout: string } => {
  const result = Bun.spawnSync([...command], {
    cwd,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return { exitCode: result.exitCode, stdout: result.stdout.toString().trim() };
};

const runScript = async (
  root: string,
  script: CheckScript,
): Promise<ScriptRun> => {
  const child = Bun.spawn([process.execPath, 'run', script], {
    cwd: root,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { exitCode, output: `${stdout}${stderr}` };
};

const fetchMain = async (): Promise<boolean> =>
  run(['git', 'fetch', '--quiet', 'origin', 'main'], PROJECT_ROOT).exitCode ===
  0;

/** `origin/main:./path` names the path relative to the directory Git runs in. The text stays untrimmed, so its hash matches the file's. */
const readMainAt = async (
  root: string,
  path: string,
): Promise<string | undefined> => {
  const shown = Bun.spawnSync(['git', 'show', `origin/main:./${path}`], {
    cwd: root,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return shown.exitCode === 0 ? shown.stdout.toString() : undefined;
};

const SPACE = '[[:space:]]*';

const STATE_MARKER = `^${SPACE}(<!--|//|#)${SPACE}if: (event-sourcing|crud)${SPACE}(-->)?${SPACE}$`;

/** Git greps for candidates, and the block parser confirms each one in its own file syntax. */
const stateBlocksOnMain = async (): Promise<readonly string[]> => {
  const found = run(
    ['git', 'grep', '-l', '-E', STATE_MARKER, 'origin/main', '--', '.'],
    PROJECT_ROOT,
  );
  const paths = found.stdout
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => line.slice('origin/main:'.length));
  const blocks = await Promise.all(
    paths.map(async (path) => {
      const text = await readMainAt(PROJECT_ROOT, path);
      return text !== undefined && hasBlocks(path, text) ? [path] : [];
    }),
  );
  return blocks.flat();
};

const PULL_REQUEST_STATES: Readonly<Record<string, PullRequestState>> = {
  OPEN: 'open',
  MERGED: 'merged',
  CLOSED: 'closed',
};

const pullRequestState = async (
  url: string,
): Promise<PullRequestState | undefined> => {
  const viewed = run(
    ['gh', 'pr', 'view', url, '--json', 'state', '--jq', '.state'],
    PROJECT_ROOT,
  );
  return viewed.exitCode === 0 ? PULL_REQUEST_STATES[viewed.stdout] : undefined;
};

const required = (value: string | undefined, name: string): string =>
  value === undefined || value === '' ? fail(`${name} is required.`) : value;

const interviewIdAt = (
  { positionals }: CommandLine,
  index: number,
): NonNullable<ReturnType<typeof parseInterviewId>> =>
  parseInterviewId(positionals[index] ?? '') ??
  fail(
    'Name an interview: domain, architecture, ticketing, sdlc or migration.',
  );

const stepIdAt = (
  { positionals }: CommandLine,
  index: number,
): NonNullable<ReturnType<typeof parseStepId>> =>
  parseStepId(positionals[index] ?? '') ??
  fail('Name a step: core, shell, infra, pipelines or prepare-migration.');

const interview = (
  deps: InterviewDeps,
  line: CommandLine,
): Result | Promise<Result> => {
  const { positionals, values } = line;
  const action = positionals[1];
  switch (action) {
    case 'start':
    case 'resume':
    case 'pause':
    case 'redo':
      return changeInterview(deps, action, interviewIdAt(line, 2));
    case 'answer':
      return recordAnswer(
        deps,
        interviewIdAt(line, 2),
        required(positionals[3], 'The question'),
        required(values.answer, '--answer'),
      );
    case 'complete':
      return finishInterview(
        deps,
        interviewIdAt(line, 2),
        required(values.cwd, '--cwd'),
      );
    default:
      return refusal(
        'Usage: interview <start|resume|pause|redo|answer|complete> <interview>',
      );
  }
};

const build = (
  deps: BuildDeps,
  line: CommandLine,
): Result | Promise<Result> => {
  const { positionals, values } = line;
  switch (positionals[1]) {
    case 'start':
      return startBuild(deps);
    case 'run':
      return runBuild(deps.store);
    case 'runnable':
      return listRunnable(deps);
    case 'started':
      return markStarted(
        deps.store,
        stepIdAt(line, 2),
        required(values.agent, '--agent'),
      );
    case 'report':
      return recordReport(
        deps.store,
        stepIdAt(line, 2),
        values.outcome === 'shipped'
          ? {
              outcome: 'shipped',
              pullRequest: required(values['pull-request'], '--pull-request'),
              summary: values.summary,
            }
          : { outcome: 'blocked', reason: required(values.reason, '--reason') },
      );
    case 'ended':
      return recordSessionEnd(deps.store, required(values.agent, '--agent'));
    case 'reconcile':
      return reconcile(
        deps.store,
        values.live.split(',').filter((id) => id !== ''),
      );
    case 'sync':
      return syncReviews(deps);
    case 'merged':
      return confirmMerge(deps.store, stepIdAt(line, 2));
    case 'retry':
      return retry(deps.store, stepIdAt(line, 2));
    case 'ticket':
      return recordTicket(
        deps.store,
        stepIdAt(line, 2),
        required(values.ticket, '--ticket'),
      );
    default:
      return refusal(
        'Usage: build <start|run|runnable|started|report|ended|reconcile|sync|merged|retry|ticket>',
      );
  }
};

const main = async (): Promise<Result> => {
  const line = parseCommandLine();
  const location = locate(PROJECT_ROOT);
  mkdirSync(dirname(location.database), { recursive: true });
  const store = openStore(location.database, () => new Date().toISOString());
  try {
    const deps = {
      store,
      kind: PROJECT_KIND,
      projectRootOf: location.projectRootOf,
      isLinkedWorktree: location.isLinkedWorktree,
      readFile: (path: string) => readFile(path, 'utf8').catch(() => undefined),
      readBase: readMainAt,
      applyStateMode,
      runScript,
      fetchMain,
      readMain: (path: string) => readMainAt(PROJECT_ROOT, path),
      stateBlocksOnMain,
      pullRequestState,
    };
    const [command] = line.positionals;
    if (command === 'display') return showDisplay(deps);
    if (command === 'interview') return await interview(deps, line);
    if (command === 'build') return await build(deps, line);
    return refusal('Usage: arca.ts <display | interview ... | build ...>');
  } finally {
    store.close();
  }
};

const result = await main().catch((error: unknown) => {
  if (error instanceof UsageError) return refusal(error.message);
  throw error;
});
if (result.exitCode === 0) console.info(result.text);
else console.error(result.text);
process.exitCode = result.exitCode;
