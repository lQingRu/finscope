# Issue 7 · QA v2

Code under test: `dd3b60d`, after staging and the new Overview layout (#41) were merged in.

| Check                                                                                                | Result                                                |
| ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Config verify command in Docker, PostgreSQL 17                                                       | exit 0, 51/51 API tests and the build                 |
| Full browser suite, normal 5 s limits                                                                | 90/90 in one run                                      |
| `../issue-7-qa-v1/real-stack.mjs` on Docker PostgreSQL 17: rendered page, real API, stand-in sign-in | 8/8 steps, no page errors, console errors or 5xx      |
| Security check of the PR diff                                                                        | 0 findings, run inline without the separate sub-tasks |
| Real Google sign-in                                                                                  | not run: replaced by a stand-in                       |

The script now reads the **Holdings status** section of the new Overview. It also moves between Overview and
Investments with links instead of reloading, so it checks that a saved price replaces the partial status already loaded.
Set `FINSCOPE_EVIDENCE_DIR` to this folder to recreate these screenshots.

Test locations for each criterion are in the [v1 report](../issue-7-qa-v1/REPORT.md).
