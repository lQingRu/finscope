# Issue 40 · QA v1

Code under test: `5c23164`, plus one new browser test.

| Check                                                                                    | Result                                      |
| ---------------------------------------------------------------------------------------- | ------------------------------------------- |
| Config verify command (install, 45 API tests on PostgreSQL 17, typecheck, build)         | exit 0                                      |
| Browser suite                                                                            | 97/97 on `5c23164`, 98/98 with the new test |
| `real-stack.mjs`: rendered pages, real API, disposable PostgreSQL; only sign-in replaced | 6/6 steps, no page errors or 5xx            |
| New test with saving no longer blocking dismissal                                        | fails, as it should                         |
| New test with navigation no longer blocked                                               | fails, as it should                         |
| New test with the form left enabled during a save                                        | fails, as it should                         |

The first real-stack run stopped in step 5 because the script read balances from the wrong URL. The script was corrected; the app was not changed.

`before-*.png` shows Accounts on `d2316a5` and `after-*.png` on `5c23164`, both after a background refresh fails with a draft open.

## Security review

Reviewed the diff against `staging`: 0 findings. Done in one pass by the QA lane, without the separate finding and false-positive sub-tasks, which this session could not launch.

## Test gaps (not written)

- Medium: a 401 or 403 reply to a Quick actions save has no browser test.
- Medium: Tab containment in the transaction and trade forms is checked only by `real-stack.mjs`. The committed suite covers the transfer form.
