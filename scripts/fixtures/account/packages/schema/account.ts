import type { AccountCommand } from '@<project>/core';
import { z } from 'zod';
import type { Assert, Same } from './same.ts';

// Whole minor units, such as pence, so no rounding can move money.
const amountSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export const accountCommandSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('open_account') }),
  z.strictObject({ type: z.literal('deposit_funds'), amount: amountSchema }),
  z.strictObject({ type: z.literal('withdraw_funds'), amount: amountSchema }),
  z.strictObject({ type: z.literal('close_account') }),
]);

// The shell passes the parsed command straight to the gate, so a command on one side only fails to compile.
export type AccountCommandMatchesCore = Assert<
  Same<z.infer<typeof accountCommandSchema>, AccountCommand>
>;
