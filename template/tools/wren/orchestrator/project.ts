import type { ProjectKind } from './vocabulary.ts';

// Bootstrap keeps the line for the kind of project it copied.
// if: greenfield
export const PROJECT_KIND: ProjectKind = 'greenfield';
// if: migration
export const PROJECT_KIND: ProjectKind = 'migration';
// end
