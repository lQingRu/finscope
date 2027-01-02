# Issue 7 · QA v4

Code under test: `e282c53`, the R3 fix: deleting an ETF's last trade also deletes its saved prices.

| Check                                                                                                | Result                                                |
| ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Config verify command in Docker, PostgreSQL 17, with the new API test                                | exit 0, 54/54 API tests and the build                 |
| `../issue-7-qa-v1/real-stack.mjs` on Docker PostgreSQL 17: rendered page, real API, stand-in sign-in | 10/10 steps, no page errors or 5xx                    |
| New R3 browser step with the price removal taken out                                                 | fails: the ETF bought again is not awaiting a price   |
| New API test, a price saved during a deletion, with the price save taken out of the lock             | fails: the price is saved with 200 instead of 400     |
| Full browser suite                                                                                   | 102/102 on the first run                              |
| Security check of the PR diff                                                                        | 0 findings, run inline without the separate sub-tasks |
| Real Google sign-in                                                                                  | not run: replaced by a stand-in                       |

The R3 step deletes trades through the dialog on a 375 px page. It also checks that the price stays while another brokerage
account still holds the ETF, and that Overview counts the ETF as awaiting a price after it is bought again.

Two script mistakes were corrected while writing that step: it had to open the trade history first, and it expected the wrong
plural on Overview. The app needed no change.

Test locations for each criterion are in the [v1 report](../issue-7-qa-v1/REPORT.md). Set `FINSCOPE_EVIDENCE_DIR` to this
folder to recreate the screenshots.
