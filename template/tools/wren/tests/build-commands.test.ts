import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  confirmMerge,
  listRunnable,
  markStarted,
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
import { requiredInterviews } from '../orchestrator/build-plan.ts';
import { INTERVIEWS } from '../orchestrator/interviews/index.ts';
import { INTERVIEW_IDS, type ProjectKind } from '../orchestrator/vocabulary.ts';
import { answeredRecord } from './answers.ts';
import { createFakes, type Fakes } from './fake-store.ts';

const PULL_REQUEST = 'https://github.com/org/repo/pull/1';

const completeInterviews = (fakes: Fakes, kind: ProjectKind): void => {
  for (const id of INTERVIEW_IDS)
    fakes.store.writeInterview(answeredRecord(id, kind, 'complete'));
  for (const id of requiredInterviews(kind))
    for (const output of INTERVIEWS[id].outputs)
      fakes.main.set(output.path, 'Written.');
};

const runnable = (fakes: Fakes): readonly string[] =>
  JSON.parse(listRunnable(fakes).text).map(
    (entry: { readonly step: string }) => entry.step,
  );

const sha256 = (text: string): string =>
  createHash('sha256').update(text).digest('hex');

describe('starting the build', () => {
  test('refuses while an interview is incomplete', async () => {
    const fakes = createFakes('greenfield');
    fakes.store.writeInterview(
      answeredRecord('domain', 'greenfield', 'complete'),
    );

    expect(await startBuild(fakes)).toEqual({
      exitCode: 1,
      text: 'The build starts once every interview is complete. Still to complete: architecture, ticketing, sdlc.',
    });
    expect(runnable(fakes)).toEqual([]);
  });

  test('refuses while origin/main lacks an output or still holds its placeholder', async () => {
    const fakes = createFakes('greenfield');
    completeInterviews(fakes, 'greenfield');
    fakes.main.delete('DOMAIN.md');
    fakes.main.set('AGENTS.md', 'Autonomy: <agent autonomy>');

    expect((await startBuild(fakes)).text).toBe(
      [
        'Each build session starts from origin/main, which is not ready. Merge the interview outputs first.',
        '- DOMAIN.md is missing.',
        '- AGENTS.md still holds <agent autonomy>.',
      ].join('\n'),
    );
  });

  test('refuses while origin/main still holds the version a redone interview replaced', async () => {
    const fakes = createFakes('greenfield');
    completeInterviews(fakes, 'greenfield');
    fakes.store.writeOutputs('domain', 2, [
      {
        path: 'DOMAIN.md',
        sha256: sha256('Redone.'),
        baseSha256: sha256('Written.'),
      },
    ]);

    expect((await startBuild(fakes)).text).toContain(
      'DOMAIN.md is still the version from before the domain interview.',
    );
    fakes.main.set('DOMAIN.md', 'Redone, then edited in review.');
    expect((await startBuild(fakes)).exitCode).toBe(0);
  });

  test('refuses while origin/main still holds state-mode blocks', async () => {
    const fakes = createFakes('greenfield');
    completeInterviews(fakes, 'greenfield');
    fakes.stateBlocks.push('DOMAIN.md');

    expect((await startBuild(fakes)).text).toContain(
      'DOMAIN.md still hold state-mode blocks.',
    );
  });

  test('refuses when origin cannot be fetched', async () => {
    const fakes = createFakes('greenfield');
    completeInterviews(fakes, 'greenfield');
    fakes.origin.isReachable = false;

    expect((await startBuild(fakes)).text).toBe(
      'The build starts from origin/main, and fetching it failed.',
    );
  });

  test('offers tickets and spawns nothing until the offer is answered', async () => {
    const fakes = createFakes('migration');
    completeInterviews(fakes, 'migration');

    expect(JSON.parse((await startBuild(fakes)).text)).toEqual({
      message:
        'Started the build plan: core, shell, infra, pipelines, prepare-migration.',
      offerTickets: true,
    });
    expect(listRunnable(fakes).exitCode).toBe(1);
    expect(JSON.parse((await startBuild(fakes)).text)).toEqual({
      message: 'The build has already started.',
      offerTickets: true,
    });

    expect(runBuild(fakes.store).exitCode).toBe(0);
    expect(runnable(fakes)).toEqual(['core', 'prepare-migration']);
    expect(JSON.parse((await startBuild(fakes)).text).offerTickets).toBe(false);
  });
});

describe('a running build', () => {
  const started = async (): Promise<Fakes> => {
    const fakes = createFakes('greenfield');
    completeInterviews(fakes, 'greenfield');
    await startBuild(fakes);
    runBuild(fakes.store);
    return fakes;
  };

  test('runs the next step once a pull request merges', async () => {
    const fakes = await started();
    recordTicket(fakes.store, 'core', '#12');
    expect(JSON.parse(listRunnable(fakes).text)[0].prompt).toContain(
      'Reference the ticket #12',
    );
    markStarted(fakes.store, 'core', 'agent-1');
    recordReport(fakes.store, 'core', {
      outcome: 'shipped',
      pullRequest: PULL_REQUEST,
      summary: 'Built.',
    });

    expect(runnable(fakes)).toEqual([]);
    fakes.pullRequests.set(PULL_REQUEST, 'merged');
    await syncReviews(fakes);
    expect(runnable(fakes)).toEqual(['shell']);
  });

  test('fails a step whose session ends without a report and runs it again on a retry', async () => {
    const fakes = await started();
    markStarted(fakes.store, 'core', 'agent-1');
    recordSessionEnd(fakes.store, 'agent-1');

    expect(fakes.store.readSteps()[0]).toMatchObject({
      status: 'failed',
      reason: 'The session ended without a report.',
    });
    retry(fakes.store, 'core');
    expect(runnable(fakes)).toEqual(['core']);
  });

  test('fails a running step whose session is gone', async () => {
    const fakes = await started();
    markStarted(fakes.store, 'core', 'agent-1');

    expect(reconcile(fakes.store, ['agent-2']).text).toBe(
      'Lost the sessions of core.',
    );
    expect(fakes.store.readSteps()[0]?.status).toBe('failed');
  });

  test('completes a step the user confirms merged', async () => {
    const fakes = await started();
    markStarted(fakes.store, 'core', 'agent-1');
    recordReport(fakes.store, 'core', {
      outcome: 'shipped',
      pullRequest: PULL_REQUEST,
      summary: '',
    });

    expect(confirmMerge(fakes.store, 'core').text).toBe(
      'The core step is complete.',
    );
  });

  test('shows the plan in the band once it starts', async () => {
    const fakes = await started();

    expect(JSON.parse(showDisplay(fakes).text).band).toBe(
      'arca build 0/4 · core pending · shell pending · infra pending · pipelines pending',
    );
  });
});
