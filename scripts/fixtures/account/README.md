# Account fixture

The smallest domain that exercises every check in the template, for both persistence modes: a ledger account that opens, takes deposits and withdrawals and closes. `scripts/test-bootstrap.ts` lays it over each bootstrapped profile, runs `bun verify` and `bun mutation` and then applies its breakages to it.

| Layer  | Files                                                                    |
| ------ | ------------------------------------------------------------------------ |
| Domain | `DOMAIN.md`, `core/vocabulary.ts`                                        |
| Core   | `core/account.ts`, with the examples and one property per invariant      |
| Schema | `packages/schema/account.ts` ties the command schema to `AccountCommand` |

The files use the same conditional blocks and placeholders as `template/`.
