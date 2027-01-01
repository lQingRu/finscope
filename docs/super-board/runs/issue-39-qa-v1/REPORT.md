# Issue 39 · QA v1

Code under test: `8b3fcd5`, plus one new browser test.

| Check                                                                                   | Result                               |
| --------------------------------------------------------------------------------------- | ------------------------------------ |
| Config verify command (install, 45 API tests on PostgreSQL 17, typecheck, build)        | exit 0                               |
| `real-stack.mjs`: rendered page, real API, disposable PostgreSQL; only sign-in replaced | 8/8 steps, no page errors or 5xx     |
| Browser suite, run 1 (5 s limits, load average 80–137)                                  | 74/75 · one page load passed 5 s     |
| Browser suite, run 2 (5 s limits, load average 62–164)                                  | 72/75 · three other tests passed 5 s |
| Browser suite, same assertions, limits raised to 60 s                                   | 75/75                                |
| New signed-out test with `/investments` moved outside the sign-in gate                  | fails, as it should                  |

No test failed in both 5 s runs. All four failures were timeouts, not wrong results.

## Coverage by criterion

Line numbers are in `apps/web/test/shell.test.mjs` unless stated.

| AC  | Tests                                                                           |
| --- | ------------------------------------------------------------------------------- |
| 1   | 252, 432, real-stack AC1                                                        |
| 2   | 252, 432, 458, 470, 484, 752, real-stack AC2                                    |
| 3   | 491, 517, real-stack AC3                                                        |
| 4   | 575, 660, 692, `apps/api/test/etf-trades.int.test.ts:195`, real-stack AC4       |
| 5   | 517, 728, 772 (new), `apps/api/test/etf-trades.int.test.ts:195`, real-stack AC5 |
| 6   | 1932, real-stack AC6                                                            |
