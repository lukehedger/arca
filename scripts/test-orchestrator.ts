// Drives the orchestrator CLI in a bootstrapped project, as the wren mod does: the database initialises, the build
// gate refuses, the architecture interview pauses, resumes and completes, and the state mode reaches the checkout.
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ARCHITECTURE_DECISIONS } from '../template/tools/wren/orchestrator/interviews/architecture.ts';
import type { ProjectKind, StateMode } from '../template/tools/wren/orchestrator/vocabulary.ts';

export type Harness = {
  readonly run: (command: readonly string[], cwd: string) => Promise<{ readonly exitCode: number; readonly output: string }>;
  readonly check: (condition: boolean, message: string, output?: string) => void;
};

const NEXT_QUESTION = /Next question \(architecture\/(?<question>[a-z-]+)\)/u;

const REQUIRED: Readonly<Record<ProjectKind, string>> = {
  greenfield: 'Still to complete: domain, architecture, ticketing, sdlc.',
  migration: 'Still to complete: domain, architecture, ticketing, sdlc, migration.',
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
    const answer = question === 'state-mode' ? state : 'An answer';
    await answerUntilOutputs(await mustPass('interview', 'answer', 'architecture', question, '--answer', answer));
  };

  const first = await mustPass('interview', 'start', 'architecture');
  await mustPass('interview', 'answer', 'architecture', 'state-mode', '--answer', state);
  await mustPass('interview', 'pause', 'architecture');
  const resumed = await mustPass('interview', 'resume', 'architecture');
  harness.check(first.includes('architecture/state-mode') && resumed.includes('architecture/synchronous-operations'), 'The interview did not resume at its next question', resumed);
  await answerUntilOutputs(resumed);

  const early = await arca('interview', 'complete', 'architecture', '--cwd', appRoot);
  harness.check(early.exitCode !== 0 && early.output.includes('ARCHITECTURE.md still holds'), 'The interview completed with a placeholder in its output', early.output);

  const architecture = join(appRoot, 'ARCHITECTURE.md');
  await writeFile(architecture, (await readFile(architecture, 'utf8')).replace(ARCHITECTURE_DECISIONS, `### State mode\n\nThe core uses ${state}.`));
  const completed = await mustPass('interview', 'complete', 'architecture', '--cwd', appRoot);
  harness.check(completed.includes(`Applied the ${state} state mode`), 'Completing the architecture interview did not apply the state mode', completed);

  const otherMode = state === 'crud' ? 'event-sourcing' : 'crud';
  for (const path of [`packages/store/${otherMode}.ts`, `packages/gate/${otherMode}.ts`]) {
    harness.check(!existsSync(join(appRoot, path)), `${path} belongs to the other mode but is still in the checkout`);
  }
  const domain = await readFile(join(appRoot, 'DOMAIN.md'), 'utf8');
  harness.check(!domain.includes('<!-- if: '), 'DOMAIN.md still holds a state-mode block');
  harness.check((await mustPass('display')).includes('architecture complete'), 'The band does not show the complete interview');
};
