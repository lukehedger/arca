import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { openStore } from '../orchestrator/store.ts';
import { INTERVIEW_IDS } from '../orchestrator/vocabulary.ts';
import { answeredRecord } from './answers.ts';

const PROCESSES = 6;

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

test('claims each runnable step once across processes that claim at the same time', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'arca-claim-'));
  directories.push(directory);
  const path = join(directory, 'arca.db');
  const store = openStore(path, () => new Date().toISOString());
  for (const id of INTERVIEW_IDS)
    store.writeInterview(answeredRecord(id, 'greenfield', 'complete'));
  store.startBuild(['core', 'shell']);
  store.armBuild();
  store.close();

  const claims = await Promise.all(
    Array.from({ length: PROCESSES }, async () => {
      const child = Bun.spawn(
        [process.execPath, join(import.meta.dirname, 'claim-race.ts'), path],
        { stdout: 'pipe', stderr: 'inherit' },
      );
      const [stdout] = await Promise.all([
        new Response(child.stdout).text(),
        child.exited,
      ]);
      return z.array(z.string()).parse(JSON.parse(stdout));
    }),
  );

  expect(claims.flat()).toEqual(['core']);
  const reopened = openStore(path, () => new Date().toISOString());
  expect(reopened.readSteps()[0]?.status).toBe('starting');
  reopened.close();
});
