// The build commands of the orchestrator CLI. The Claude Code mod spawns the sessions and reports back through them.
import { createHash } from 'node:crypto';
import {
  buildGate,
  failStep,
  mergeStep,
  planFor,
  retryStep,
  runnableSteps,
  shipStep,
  type StepRecord,
  STEPS,
  startStep,
  ticketStep,
} from './build-plan.ts';
import { builderPrompt } from './builder.ts';
import { displayOf } from './display.ts';
import {
  ok,
  readInterviews,
  type Result,
  refusal,
} from './interview-commands.ts';
import type { Outcome } from './interview.ts';
import { INTERVIEWS } from './interviews/index.ts';
import type { Store } from './store.ts';
import type { InterviewId, ProjectKind, StepId } from './vocabulary.ts';

export type PullRequestState = 'open' | 'merged' | 'closed';

export type BuildDeps = {
  readonly store: Store;
  readonly kind: ProjectKind;
  /** Fetches origin/main, and answers false when the fetch fails. */
  readonly fetchMain: () => Promise<boolean>;
  /** A path's text on origin/main, relative to the project root. */
  readonly readMain: (path: string) => Promise<string | undefined>;
  /** The files on origin/main that still hold a state-mode block. */
  readonly stateBlocksOnMain: () => Promise<readonly string[]>;
  readonly pullRequestState: (
    url: string,
  ) => Promise<PullRequestState | undefined>;
};

const json = (value: unknown): Result => ok(JSON.stringify(value));

const snapshotOf = (deps: Pick<BuildDeps, 'store' | 'kind'>) => ({
  kind: deps.kind,
  interviews: readInterviews(deps.store),
  isBuildStarted: deps.store.readBuildStart() !== undefined,
  steps: deps.store.readSteps(),
});

export const showDisplay = (deps: Pick<BuildDeps, 'store' | 'kind'>): Result =>
  json(displayOf(snapshotOf(deps)));

const findStep = (store: Store, id: StepId): StepRecord | undefined =>
  store.readSteps().find((step) => step.id === id);

const saveStep = (
  store: Store,
  outcome: Outcome<StepRecord>,
  kind: string,
  detail: string,
): Result => {
  if (outcome.outcome === 'refused') return refusal(outcome.reason);
  store.writeStep(outcome.value);
  store.log({ subject: outcome.value.id, kind, detail });
  return ok(`The ${outcome.value.id} step is ${outcome.value.status}.`);
};

const withStep = (
  store: Store,
  id: StepId,
  change: (step: StepRecord) => Result,
): Result => {
  const step = findStep(store, id);
  return step === undefined
    ? refusal(`The build plan has no ${id} step. Run /build start first.`)
    : change(step);
};

const sha256 = (text: string): string =>
  createHash('sha256').update(text).digest('hex');

/** What keeps one interview's outputs on origin/main from being the ones it wrote. */
const outputProblems = async (
  deps: BuildDeps,
  id: InterviewId,
): Promise<readonly string[]> => {
  const recorded = deps.store.readOutputs(id);
  const problems = await Promise.all(
    INTERVIEWS[id].outputs.map(async (output) => {
      const text = await deps.readMain(output.path);
      if (text === undefined) return [`${output.path} is missing.`];
      const left = output.placeholders.filter((placeholder) =>
        text.includes(placeholder),
      );
      if (left.length > 0)
        return [`${output.path} still holds ${left.join(', ')}.`];
      // A pull request may change an output in review, so only the version it replaced shows it never merged.
      const written = recorded.find((row) => row.path === output.path);
      const isUnmerged =
        written?.baseSha256 !== undefined &&
        written.baseSha256 !== written.sha256 &&
        sha256(text) === written.baseSha256;
      return isUnmerged
        ? [
            `${output.path} is still the version from before the ${id} interview.`,
          ]
        : [];
    }),
  );
  return problems.flat();
};

/** What keeps origin/main from holding the outputs and resolved state mode one step reads. */
const stepMainProblems = async (
  deps: BuildDeps,
  id: StepId,
): Promise<readonly string[]> => {
  const needed = STEPS[id].interviews(deps.kind);
  const outputs = await Promise.all(
    needed.map((interview) => outputProblems(deps, interview)),
  );
  const blocks = needed.includes('architecture')
    ? await deps.stateBlocksOnMain()
    : [];
  return [
    ...outputs.flat(),
    ...(blocks.length === 0
      ? []
      : [`${blocks.join(', ')} still hold state-mode blocks.`]),
  ];
};

const unmergedRefusal = (problems: readonly string[]): Result =>
  refusal(
    [
      'Each build session starts from origin/main, which is not ready. Merge the interview outputs first.',
      ...[...new Set(problems)].map((problem) => `- ${problem}`),
    ].join('\n'),
  );

/** Sessions spawn once the ticket offer is answered, or straight away when there is no offer to answer. */
const startedBuild = (deps: BuildDeps, message: string): Result => {
  const offerTickets =
    readInterviews(deps.store).ticketing.status === 'complete' &&
    !deps.store.isBuildArmed();
  if (!offerTickets) deps.store.armBuild();
  return json({ message, offerTickets });
};

/** Starts the plan once at least one starting step's interviews are complete and their outputs are on origin/main. */
export const startBuild = async (deps: BuildDeps): Promise<Result> => {
  if (deps.store.readBuildStart() !== undefined)
    return startedBuild(deps, 'The build has already started.');
  const gate = buildGate(readInterviews(deps.store), deps.kind);
  if (gate.outcome === 'refused') return refusal(gate.reason);
  if (!(await deps.fetchMain()))
    return refusal(
      'The build starts from origin/main, and fetching it failed.',
    );
  const checked = await Promise.all(
    gate.value.map(async (id) => ({
      id,
      problems: await stepMainProblems(deps, id),
    })),
  );
  if (checked.every((entry) => entry.problems.length > 0)) {
    return unmergedRefusal(checked.flatMap((entry) => entry.problems));
  }
  deps.store.startBuild(planFor(deps.kind));
  deps.store.log({
    subject: 'build',
    kind: 'started',
    detail: planFor(deps.kind).join(', '),
  });
  return startedBuild(
    deps,
    `Started the build plan: ${planFor(deps.kind).join(', ')}.`,
  );
};

/** Lets the started build spawn its sessions, once the ticket offer is answered. */
export const runBuild = (store: Store): Result => {
  if (store.readBuildStart() === undefined)
    return refusal('The build has not started. Run /build start first.');
  if (!store.isBuildArmed()) {
    store.armBuild();
    store.log({ subject: 'build', kind: 'armed', detail: '' });
  }
  return ok('The build runs its steps.');
};

/** The steps the mod may spawn now, with the prompt for each session. */
export const listRunnable = async (deps: BuildDeps): Promise<Result> => {
  if (deps.store.readBuildStart() === undefined) return json([]);
  if (!deps.store.isBuildArmed())
    return refusal(
      'The build waits for the answer to the ticket offer. Run /build start to see it again.',
    );
  const candidates = runnableSteps(
    deps.store.readSteps(),
    readInterviews(deps.store),
    deps.kind,
  );
  if (candidates.length === 0) return json([]);
  if (!(await deps.fetchMain()))
    return refusal(
      'Each build session starts from origin/main, and fetching it failed.',
    );
  const checked = await Promise.all(
    candidates.map(async (step) => ({
      step,
      problems: await stepMainProblems(deps, step.id),
    })),
  );
  const ready = checked
    .filter((entry) => entry.problems.length === 0)
    .map((entry) => entry.step);
  if (ready.length === 0) {
    return unmergedRefusal(checked.flatMap((entry) => entry.problems));
  }
  return json(
    ready.map((step) => ({
      step: step.id,
      description: STEPS[step.id].title,
      prompt: builderPrompt(step, deps.kind),
    })),
  );
};

export const markStarted = (
  store: Store,
  id: StepId,
  agentId: string,
): Result =>
  withStep(store, id, (step) =>
    saveStep(store, startStep(step, agentId), 'session started', agentId),
  );

export type Report =
  | {
      readonly outcome: 'shipped';
      readonly pullRequest: string;
      readonly summary: string;
    }
  | { readonly outcome: 'blocked'; readonly reason: string };

export const recordReport = (
  store: Store,
  id: StepId,
  report: Report,
): Result =>
  withStep(store, id, (step) =>
    report.outcome === 'shipped'
      ? saveStep(
          store,
          shipStep(step, report.pullRequest, report.summary),
          'shipped',
          report.pullRequest,
        )
      : saveStep(
          store,
          failStep(step, report.reason),
          'blocked',
          report.reason,
        ),
  );

/** A session that ends while its step still runs never reported, so the step fails. */
export const recordSessionEnd = (store: Store, agentId: string): Result => {
  const step = store
    .readSteps()
    .find(
      (candidate) =>
        candidate.status === 'running' && candidate.agentId === agentId,
    );
  if (step === undefined) return ok('No running step belongs to that session.');
  return saveStep(
    store,
    failStep(step, 'The session ended without a report.'),
    'session ended',
    agentId,
  );
};

/** Fails each running step whose session is gone, such as after Claude Code restarts. */
export const reconcile = (
  store: Store,
  liveAgentIds: readonly string[],
): Result => {
  const lost = store
    .readSteps()
    .filter(
      (step) =>
        step.status === 'running' && !liveAgentIds.includes(step.agentId),
    );
  for (const step of lost) {
    saveStep(
      store,
      failStep(step, `Its session is gone. Run /build retry ${step.id}.`),
      'session lost',
      '',
    );
  }
  return ok(
    lost.length === 0
      ? 'Every running step has its session.'
      : `Lost the sessions of ${lost.map((step) => step.id).join(', ')}.`,
  );
};

/** Completes each step whose pull request merged and fails each one whose pull request closed. */
export const syncReviews = async (deps: BuildDeps): Promise<Result> => {
  const reviews = deps.store
    .readSteps()
    .filter((step) => step.status === 'review');
  const lines: string[] = [];
  for (const step of reviews) {
    if (step.status !== 'review') continue;
    const state = await deps.pullRequestState(step.pullRequest);
    if (state === 'merged')
      lines.push(
        saveStep(deps.store, mergeStep(step), 'merged', step.pullRequest).text,
      );
    if (state === 'closed') {
      lines.push(
        saveStep(
          deps.store,
          failStep(step, `${step.pullRequest} closed without merging.`),
          'closed',
          step.pullRequest,
        ).text,
      );
    }
  }
  return ok(lines.length === 0 ? 'No pull request changed.' : lines.join('\n'));
};

export const confirmMerge = (store: Store, id: StepId): Result =>
  withStep(store, id, (step) =>
    saveStep(store, mergeStep(step), 'merged', 'confirmed by the user'),
  );

export const retry = (store: Store, id: StepId): Result =>
  withStep(store, id, (step) =>
    saveStep(store, retryStep(step), 'retried', `attempt ${step.attempt + 1}`),
  );

export const recordTicket = (
  store: Store,
  id: StepId,
  ticket: string,
): Result =>
  withStep(store, id, (step) => {
    store.writeStep(ticketStep(step, ticket));
    store.log({ subject: id, kind: 'ticketed', detail: ticket });
    return ok(`The ${id} step tracks ${ticket}.`);
  });
