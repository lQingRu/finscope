# Issue 7 · QA v1

Code under test: `1dea7a9`, plus three new unit tests.

| Check                                                            | Result                                           |
| ---------------------------------------------------------------- | ------------------------------------------------ |
| Browser suite, normal 5 s limits                                 | 79/79                                            |
| `real-stack.mjs`: rendered page, real API, only sign-in replaced | 8/8 steps, no page errors, console errors or 5xx |
| `etf-trades.int.test.ts` on PGlite (PostgreSQL 17.5)             | 13/13                                            |
| `pnpm build`                                                     | exit 0                                           |
| Six deliberate faults in the valuation and date rules            | each fails a new unit test                       |
| Config verify command                                            | not run: the local Docker engine returns errors  |

PGlite, a single-session WebAssembly build of PostgreSQL, stood in for the Docker database.
The whole API suite does not pass on it: run one file at a time, 42/51 pass and the other 9, all in
`transactions.int.test.ts`, time out. That file tests locks across connections and is not changed here.
The CI `verify` job runs the whole suite on a PostgreSQL server.

## Coverage by criterion

| AC  | API tests (`apps/api/test`)                                                                    | Browser test (`apps/web/test/shell.test.mjs`) | `real-stack.mjs`                             |
| --- | ---------------------------------------------------------------------------------------------- | --------------------------------------------- | -------------------------------------------- |
| 1   | `etf-trades.int.test.ts:643`                                                                   | 2039                                          | AC1                                          |
| 2   | `etf-trades.int.test.ts:643`                                                                   | 2039                                          | AC2 (two steps)                              |
| 3   | `etf-trades.int.test.ts:692`                                                                   | 2039                                          | AC3 (two steps)                              |
| 4   | `etf-trades.int.test.ts:760`, `etf-trades.unit.test.ts` (new, today and tomorrow in Singapore) | 2039                                          | AC4                                          |
| 5   | `etf-trades.int.test.ts:302`, `etf-trades.int.test.ts:760`                                     | 2039, 2136                                    | AC5, with desktop, tablet and mobile screens |

The new unit tests also cover an unrealised loss, 16-decimal market values, and sold-out holdings with a saved quote.
