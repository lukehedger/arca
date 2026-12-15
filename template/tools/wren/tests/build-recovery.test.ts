import { describe, expect, test } from 'bun:test';
import {
  runBuild,
  showDisplay,
  startBuild,
} from '../orchestrator/build-commands.ts';
import { requiredInterviews } from '../orchestrator/build-plan.ts';
import {
  address,
  confirmMerge,
  redo,
  retry,
  setAutoAdvance,
  skip,
} from '../orchestrator/build-recovery.ts';
import {
  markStarted,
  recordReport,
  recordSessionEnd,
} from '../orchestrator/build-sessions.ts';
import { INTERVIEWS } from '../orchestrator/interviews/index.ts';
import type { Result } from '../orchestrator/result.ts';
import { INTERVIEW_IDS, type StepId } from '../orchestrator/vocabulary.ts';
import { answeredRecord } from './answers.ts';
import { createFakes, type Fakes } from './fake-store.ts';

const PULL_REQUEST = 'https://github.com/org/repo/pull/1';

const claimed = (result: Result): readonly string[] =>
  (result.claims ?? []).map((claim) => claim.step);

/** A greenfield build whose core is claimed. */
const started = async (): Promise<{ fakes: Fakes; first: Result }> => {
  const fakes = createFakes('greenfield');
  for (const id of INTERVIEW_IDS)
    fakes.store.writeInterview(answeredRecord(id, 'greenfield', 'complete'));
  for (const id of requiredInterviews('greenfield'))
    for (const output of INTERVIEWS[id].outputs)
      fakes.main.set(output.path, 'Written.');
  await startBuild(fakes);
  return { fakes, first: await runBuild(fakes) };
};

/** Runs a claimed step's session to its pull request. */
const ship = (fakes: Fakes, claimResult: Result, agentId = 'agent-1'): void => {
  const [claim] = claimResult.claims ?? [];
  if (claim === undefined) throw new Error('Nothing was claimed.');
  markStarted(fakes.store, claim.step, claim.claimId, agentId);
  recordReport(fakes.store, claim.step, {
    outcome: 'shipped',
    pullRequest: PULL_REQUEST,
    summary: 'Built.',
  });
};

const statusOf = (fakes: Fakes, id: StepId) =>
  fakes.store.readSteps().find((step) => step.id === id)?.status;

describe('recovering a step', () => {
  test('runs a failed step again on a retry', async () => {
    const { fakes, first } = await started();
    const [claim] = first.claims ?? [];
    if (claim === undefined) throw new Error('Nothing was claimed.');
    markStarted(fakes.store, 'core', claim.claimId, 'agent-1');
    recordSessionEnd(fakes.store, 'agent-1');

    expect(claimed(await retry(fakes, 'core'))).toEqual(['core']);
  });

  test('completes a step the user confirms merged and claims the next one', async () => {
    const { fakes, first } = await started();
    ship(fakes, first);

    const merged = await confirmMerge(fakes, 'core');

    expect(merged.text).toBe('The core step is complete.');
    expect(claimed(merged)).toEqual(['shell']);
  });

  test('skips a step a person built, so the next one starts', async () => {
    const { fakes, first } = await started();
    const [claim] = first.claims ?? [];
    if (claim === undefined) throw new Error('Nothing was claimed.');

    expect((await skip(fakes, 'core', 'Built by hand.')).text).toBe(
      'The core step is starting, so it cannot skip.',
    );
    markStarted(fakes.store, 'core', claim.claimId, 'agent-1');
    recordReport(fakes.store, 'core', { outcome: 'blocked', reason: 'Stuck.' });
    const skipped = await skip(fakes, 'core', 'Built by hand.');

    expect(skipped.text).toBe('The core step is skipped.');
    expect(claimed(skipped)).toEqual(['shell']);
    expect(showDisplay(fakes).pane).toContain(
      '| skipped | - | Built by hand. |',
    );
  });

  test('redoes a complete step from origin/main and names the steps built on it', async () => {
    const { fakes, first } = await started();
    ship(fakes, first);
    const merged = await confirmMerge(fakes, 'core');
    ship(fakes, merged, 'agent-2');

    const redone = await redo(fakes, 'core');

    expect(redone.text).toBe(
      'The core step is pending. These steps already built on it: shell (review). Run /build redo for each one the change reaches.',
    );
    expect(claimed(redone)).toEqual(['core']);
    expect(redone.claims?.[0]?.prompt).toContain(
      `This step ran before and merged ${PULL_REQUEST}: Built.`,
    );
    expect((await redo(fakes, 'pipelines')).text).toBe(
      'The pipelines step is pending, so it cannot run again from origin/main.',
    );
  });
});

describe('addressing review feedback', () => {
  test('claims a step in review for a session on its pull request branch', async () => {
    const { fakes, first } = await started();
    ship(fakes, first);
    fakes.pullRequests.set(PULL_REQUEST, 'open');

    const addressed = await address(fakes, 'core');
    const [claim] = addressed.claims ?? [];

    expect(claim?.prompt).toContain('git fetch origin step-branch');
    expect(claim?.prompt).toContain(
      `address the review feedback on ${PULL_REQUEST}`,
    );
    expect(statusOf(fakes, 'core')).toBe('starting');
    if (claim === undefined) throw new Error('core was not claimed.');

    markStarted(fakes.store, 'core', claim.claimId, 'agent-2');
    expect(showDisplay(fakes).band).toContain('core addressing review');
    recordReport(fakes.store, 'core', {
      outcome: 'blocked',
      reason: 'Unclear.',
    });
    expect(statusOf(fakes, 'core')).toBe('review');
  });

  test('refuses a step with no open pull request', async () => {
    const { fakes, first } = await started();

    expect((await address(fakes, 'core')).text).toBe(
      'The core step is starting. Only a step in review has a pull request to address.',
    );
    ship(fakes, first);
    fakes.pullRequests.set(PULL_REQUEST, 'merged');
    expect((await address(fakes, 'core')).text).toBe(
      `${PULL_REQUEST} is merged. Run /build to sync it.`,
    );
  });
});

describe('auto-advance', () => {
  test('starts off, and turning it on claims the steps that can start', async () => {
    const fakes = createFakes('greenfield');
    expect((await setAutoAdvance(fakes, true)).exitCode).toBe(1);

    const { fakes: running } = await started();
    expect(running.store.isAutoAdvance()).toBe(false);
    expect((await setAutoAdvance(running, false)).text).toBe(
      'Auto-advance is off. Run /build to start the steps that are ready.',
    );
    const on = await setAutoAdvance(running, true);
    expect(on.text).toBe(
      'Auto-advance is on. The build starts each step once it can.\nNo step can start yet.',
    );
    expect(running.store.isAutoAdvance()).toBe(true);
  });
});
