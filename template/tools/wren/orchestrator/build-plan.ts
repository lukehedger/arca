import {
  type InterviewRecord,
  isRequired,
  type Outcome,
  staleScript,
} from './interview.ts';
// The build plan: its steps, their order and the gate before it. It imports no Node module, because the Claude Code mod imports it.
import { INTERVIEWS } from './interviews/index.ts';
import {
  INTERVIEW_IDS,
  type InterviewId,
  type ProjectKind,
  STEP_IDS,
  type StepId,
} from './vocabulary.ts';

export type StepDefinition = {
  readonly title: string;
  readonly requiredFor: readonly ProjectKind[];
  /** The steps whose pull requests must merge first, because each session starts from origin/main. */
  readonly dependsOn: (kind: ProjectKind) => readonly StepId[];
  /** The interviews whose outputs this step reads. */
  readonly interviews: (kind: ProjectKind) => readonly InterviewId[];
};

export const STEPS: Readonly<Record<StepId, StepDefinition>> = {
  core: {
    title: 'Build core',
    requiredFor: ['greenfield', 'migration'],
    dependsOn: () => [],
    interviews: () => ['domain', 'architecture'],
  },
  // A migration's shell routes traffic, so the behaviours it must keep are pinned first.
  shell: {
    title: 'Build shell',
    requiredFor: ['greenfield', 'migration'],
    dependsOn: (kind) =>
      kind === 'migration' ? ['core', 'prepare-migration'] : ['core'],
    interviews: (kind) =>
      kind === 'migration'
        ? ['domain', 'architecture', 'migration']
        : ['domain', 'architecture'],
  },
  infra: {
    title: 'Build infra',
    requiredFor: ['greenfield', 'migration'],
    dependsOn: () => ['shell'],
    interviews: () => ['architecture'],
  },
  // A deployment pipeline deploys the stack, so it waits for the stack.
  pipelines: {
    title: 'Build pipelines',
    requiredFor: ['greenfield', 'migration'],
    dependsOn: () => ['infra'],
    interviews: () => ['sdlc'],
  },
  'prepare-migration': {
    title: 'Prepare migration',
    requiredFor: ['migration'],
    dependsOn: () => [],
    interviews: () => ['migration'],
  },
};

export type StepRecord = {
  readonly id: StepId;
  readonly attempt: number;
  readonly ticket?: string;
} & (
  | { readonly status: 'pending' }
  | { readonly status: 'running'; readonly agentId: string }
  | {
      readonly status: 'review';
      readonly pullRequest: string;
      readonly summary: string;
    }
  | {
      readonly status: 'complete';
      readonly pullRequest: string;
      readonly summary: string;
    }
  | { readonly status: 'failed'; readonly reason: string }
);

export const planFor = (kind: ProjectKind): readonly StepId[] =>
  STEP_IDS.filter((id) => STEPS[id].requiredFor.includes(kind));

export const requiredInterviews = (kind: ProjectKind): readonly InterviewId[] =>
  INTERVIEW_IDS.filter((id) => isRequired(INTERVIEWS[id], kind));

/** Refuses a step until every interview it reads is complete and current. */
export const stepGate = (
  id: StepId,
  interviews: Readonly<Record<InterviewId, InterviewRecord>>,
  kind: ProjectKind,
): Outcome<StepId> => {
  const needed = STEPS[id].interviews(kind);
  const waiting = needed.filter(
    (interview) => interviews[interview].status !== 'complete',
  );
  if (waiting.length > 0) {
    return {
      outcome: 'refused',
      reason: `The ${id} step waits for ${waiting.join(', ')}.`,
    };
  }
  const stale = needed.flatMap(
    (interview) =>
      staleScript(INTERVIEWS[interview], interviews[interview]) ?? [],
  );
  if (stale.length > 0) return { outcome: 'refused', reason: stale.join(' ') };
  return { outcome: 'applied', value: id };
};

const startingSteps = (kind: ProjectKind): readonly StepId[] =>
  planFor(kind).filter((id) => STEPS[id].dependsOn(kind).length === 0);

/** Refuses the build until at least one starting step has every interview it needs complete. */
export const buildGate = (
  interviews: Readonly<Record<InterviewId, InterviewRecord>>,
  kind: ProjectKind,
): Outcome<readonly StepId[]> => {
  const outcomes = startingSteps(kind).map((id) =>
    stepGate(id, interviews, kind),
  );
  const ready = outcomes.flatMap((outcome) =>
    outcome.outcome === 'applied' ? [outcome.value] : [],
  );
  if (ready.length > 0) return { outcome: 'applied', value: ready };
  const reasons = outcomes.flatMap((outcome) =>
    outcome.outcome === 'refused' ? [outcome.reason] : [],
  );
  return {
    outcome: 'refused',
    reason: `No build step can start yet. ${reasons.join(' ')}`,
  };
};

/** The pending steps whose step dependencies and required interviews are all complete. */
export const runnableSteps = (
  steps: readonly StepRecord[],
  interviews: Readonly<Record<InterviewId, InterviewRecord>>,
  kind: ProjectKind,
): readonly StepRecord[] => {
  const complete = new Set(
    steps.filter((step) => step.status === 'complete').map((step) => step.id),
  );
  return steps.filter(
    (step) =>
      step.status === 'pending' &&
      STEPS[step.id]
        .dependsOn(kind)
        .every((dependency) => complete.has(dependency)) &&
      stepGate(step.id, interviews, kind).outcome === 'applied',
  );
};

const refuse = (step: StepRecord, action: string): Outcome<StepRecord> => ({
  outcome: 'refused',
  reason: `The ${step.id} step is ${step.status}, so it cannot ${action}.`,
});

const base = (
  step: StepRecord,
): Pick<StepRecord, 'id' | 'attempt' | 'ticket'> => ({
  id: step.id,
  attempt: step.attempt,
  ...(step.ticket === undefined ? {} : { ticket: step.ticket }),
});

export const startStep = (
  step: StepRecord,
  agentId: string,
): Outcome<StepRecord> =>
  step.status === 'pending'
    ? {
        outcome: 'applied',
        value: { ...base(step), status: 'running', agentId },
      }
    : refuse(step, 'start');

export const shipStep = (
  step: StepRecord,
  pullRequest: string,
  summary: string,
): Outcome<StepRecord> =>
  step.status === 'running'
    ? {
        outcome: 'applied',
        value: { ...base(step), status: 'review', pullRequest, summary },
      }
    : refuse(step, 'report a pull request');

/** A session that stops without a pull request, or ends before it reports, fails its step. */
export const failStep = (
  step: StepRecord,
  reason: string,
): Outcome<StepRecord> =>
  step.status === 'running' || step.status === 'review'
    ? { outcome: 'applied', value: { ...base(step), status: 'failed', reason } }
    : refuse(step, 'fail');

export const mergeStep = (step: StepRecord): Outcome<StepRecord> =>
  step.status === 'review'
    ? {
        outcome: 'applied',
        value: {
          ...base(step),
          status: 'complete',
          pullRequest: step.pullRequest,
          summary: step.summary,
        },
      }
    : refuse(step, 'complete');

export const retryStep = (step: StepRecord): Outcome<StepRecord> =>
  step.status === 'failed'
    ? {
        outcome: 'applied',
        value: { ...base(step), attempt: step.attempt + 1, status: 'pending' },
      }
    : refuse(step, 'run again');

export const ticketStep = (step: StepRecord, ticket: string): StepRecord => ({
  ...step,
  ticket,
});
