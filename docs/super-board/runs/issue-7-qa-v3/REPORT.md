# Issue 7 · QA v3

Code under test: `9cf8e8c`, the R2 fix on top of staging with the Quick action forms (#40).

| Check                                                                                                | Result                                                |
| ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Config verify command in Docker, PostgreSQL 17                                                       | exit 0, 52/52 API tests and the build                 |
| `../issue-7-qa-v1/real-stack.mjs` on Docker PostgreSQL 17: rendered page, real API, stand-in sign-in | 9/9 steps, no page errors or 5xx                      |
| New R2 step with the service's trade check disabled                                                  | fails waiting for the refusal message, as it should   |
| Full browser suite, 5 s limits                                                                       | run 1: 100/102, run 2: 101/102, run 3: 102/102        |
| Security check of the PR diff                                                                        | 0 findings, run inline without the separate sub-tasks |
| Real Google sign-in                                                                                  | not run: replaced by a stand-in                       |

The three browser failures were 5 s timeouts in three different tests: two on account selection in Transactions and one on a
correction draft. None covers prices. The load average was about 30 after run 1 and 8 after run 3. The two from run 1 also
passed 3 of 3 times when run alone.

Known gap, confirmed through the API: save a price, delete the ETF's only trade, then buy it again. The new holding is valued
at the old quote and shows that quote's date, instead of **Awaiting price**. R2 and the acceptance criteria do not cover this.

Test locations for each criterion are in the [v1 report](../issue-7-qa-v1/REPORT.md). Set `FINSCOPE_EVIDENCE_DIR` to this
folder to recreate the screenshots.
