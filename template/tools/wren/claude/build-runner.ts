import type { EngineInterface } from 'claude-code';
import { BUILDER_DUTIES } from '../orchestrator/builder.ts';
import { option, parseRunnable, runArca } from './arca-cli.ts';
import { refreshOriginMain } from './git.ts';
import { refreshDisplay } from './progress.tsx';

// Each build step runs as a background subagent of the builder type, which Claude Code isolates in its own worktree.

export const BUILDER_NAME = 'builder';

/** The project's own wren agent, with the duties of a build session after it. */
export async function registerBuilder($: EngineInterface): Promise<string> {
  const definition = await $.fs
    .read(`${$.plugin.root}/../../.claude/agents/wren.md`)
    .catch(() => '');
  const persona = definition.replace(/^---\n[\s\S]*?\n---\n/u, '').trim();
  const { agent } = await $.agent.register({
    name: BUILDER_NAME,
    description:
      'Runs one step of the arca build plan in its own worktree. Only /build starts it.',
    prompt: [persona, BUILDER_DUTIES]
      .filter((part) => part !== '')
      .join('\n\n'),
    model: 'opus',
    effort: 'high',
    isolation: 'worktree',
    background: true,
  });
  return agent;
}

/** A session can end before its step records it as running, so each end is kept for the spawn to see. */
const endedAgents = new Set<string>();

/** The tail of the spawns in flight. A second spawn waits for it, so it sees the steps the first one started. */
let spawning: Promise<unknown> = Promise.resolve();

const oneAtATime = <Value>(work: () => Promise<Value>): Promise<Value> => {
  const turn = spawning.then(work);
  spawning = turn.catch(() => undefined);
  return turn;
};

/** Fails the step of a build session that ended without a report. */
export async function recordAgentEnd(
  $: EngineInterface,
  agentId: string,
  builder: string,
): Promise<void> {
  endedAgents.add(agentId);
  const agent = (await $.agent.list()).find(
    (candidate) => candidate.id === agentId,
  );
  // A session gone from the list may have been a builder, and the store ignores one that owns no step.
  if (agent !== undefined && agent.type !== builder) return;
  await runArca($, ['build', 'ended', option('agent', agentId)]);
  await refreshDisplay($);
}

type RunnableStep = {
  readonly step: string;
  readonly prompt: string;
  readonly description: string;
};

async function startStep(
  $: EngineInterface,
  builder: string,
  step: RunnableStep,
): Promise<string> {
  const spawned = await $.agent.spawn({
    subagentType: builder,
    prompt: step.prompt,
    description: step.description,
  });
  if (spawned.deny !== undefined || spawned.agentId === undefined)
    return `The ${step.step} step did not start: ${spawned.deny ?? 'Claude Code gave no agent id.'}`;
  const started = await runArca($, [
    'build',
    'started',
    step.step,
    option('agent', spawned.agentId),
  ]);
  if (!started.isOk) return started.text;
  if (endedAgents.has(spawned.agentId)) {
    const ended = await runArca($, [
      'build',
      'ended',
      option('agent', spawned.agentId),
    ]);
    return `The ${step.step} step's session ${spawned.agentId} ended as it started. ${ended.text}`;
  }
  return `Started the ${step.step} step in session ${spawned.agentId}.`;
}

async function spawnSteps(
  $: EngineInterface,
  builder: string,
): Promise<string> {
  const listed = await runArca($, ['build', 'runnable']);
  if (!listed.isOk) return listed.text;
  const steps = parseRunnable(listed.text);
  if (steps.length === 0) return 'No step can start yet.';
  const refusal = await refreshOriginMain($, $.plugin.root);
  if (refusal !== undefined) return `${refusal} No step started.`;
  const lines: string[] = [];
  for (const step of steps) lines.push(await startStep($, builder, step));
  return lines.join('\n');
}

/** Starts a session for every step whose dependencies are complete, and names each one it started. */
export function spawnRunnable(
  $: EngineInterface,
  builder: string,
): Promise<string> {
  return oneAtATime(async () => {
    const answer = await spawnSteps($, builder);
    await refreshDisplay($);
    return answer;
  });
}

/** Completes the steps whose pull requests merged, then starts the steps that waited on them. */
export function continueBuild(
  $: EngineInterface,
  builder: string,
): Promise<string> {
  return oneAtATime(async () => {
    const synced = await runArca($, ['build', 'sync']);
    const spawned = await spawnSteps($, builder);
    await refreshDisplay($);
    return `${synced.text}\n${spawned}`;
  });
}
