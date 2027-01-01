## Project guidance

- Product scope and implementation status → [Product requirements](docs/product-requirements.md).
- Runtime, module boundaries, and persistence → [Architecture](docs/architecture.md).
- Engineering standards and skill dependencies → [Playbook index](docs/standards/playbook/README.md).
- Test commands, browser checks, and CI → [Testing and verification](docs/standards/testing.md).
- For an agreed one-ticket pairing workflow, invoke `$pair-implement` with the issue identifier.

## Agent skills

### Issue tracker

Track work in GitHub Issues. When reading, publishing, or linking tickets, follow `docs/agents/issue-tracker.md`.

Keep each ticket focused on its owner's work. Follow [Implementation and human verification](docs/agents/issue-tracker.md#implementation-and-human-verification) when defining acceptance criteria or handing off human-only work.

### Triage labels

When triaging an issue, use the five labels defined in `docs/agents/triage-labels.md`.

### Domain docs

FinScope uses one root glossary and one directory for architecture decisions. Before exploring a domain area, read `docs/agents/domain.md`.

## Git commits

Use Conventional Commits for every commit. Write subjects as `type(scope): imperative summary` or `type: imperative summary`, for example `feat(transactions): record everyday income and expenses`. Check every new commit subject before pushing.

<!-- super-board:begin v3.3.0 (managed; edits inside are overwritten on upgrade) -->

## Super Board

Board: Backlog · Ready · Building · QA · Review · Blocked · Done. Labels route: `qa` skips Building · `bug`, `feature`, none → built first.

| When                                           | Use                                         | NEVER                                               |
| ---------------------------------------------- | ------------------------------------------- | --------------------------------------------------- |
| Set up / repair the board                      | `/super-board onboard`                      | DON'T hand-edit config mid-run                      |
| Check tickets before a run                     | `/super-board lint`                         | NEVER run with AC-less tickets                      |
| Drain the board                                | `/super-board run`                          | NEVER build, test or merge from the orchestrator    |
| Board state / halt                             | `/super-board status` · `/super-board stop` |                                                     |
| Build one ticket                               | `/super-build`                              | NEVER build outside the card's worktree             |
| QA a branch, or a live URL alone               | `/super-qa` · `/super-qa <url>`             | NEVER mark QA pass without evidence                 |
| Review a PR, merge                             | `/super-review`                             | NEVER `gh pr merge` direct — merge gate only        |
| Turn Sentry, PostHog, PR problems into tickets | `/super-collect`                            | DON'T skip the verifier; it hands off to `/to-spec` |
| UI polish                                      | `/ui-refine-loop` (human runs it)           | board NEVER runs it                                 |
| Diagram / explainer page                       | `/visual`                                   |                                                     |
| Commit, pull, push this branch                 | `/git-sync`                                 | NEVER force push or rebase shared history           |

| Rule         | Value                                                                                                                      |
| ------------ | -------------------------------------------------------------------------------------------------------------------------- |
| Config       | `.claude/super-board/configs/<slug>.json`                                                                                  |
| Isolation    | 1 card · 1 worktree · 1 branch                                                                                             |
| Merge        | auto for normal changes · money, auth, destructive schema (DROP/TRUNCATE/RENAME) → human · PR > 2500 changed lines → human |
| Migrations   | additive → robot migrates allowed DBs only · live DB ALWAYS → 🙋 needs you                                                 |
| Blocked card | block-template comment · last line `blocked-by:` · 🙋 = needs you                                                          |
| Secrets      | NEVER read `.env`; key names via `.claude/bin/super-board-env-check.sh`                                                    |

## Writing (super-board)

| Thing            | Format → `.claude/skills/super-board/references/writing-standard.md`                                         |
| ---------------- | ------------------------------------------------------------------------------------------------------------ |
| Commit, PR title | `<emoji> [type] scope: subject` + short bullets · ✨ feat 🐛 fix 🔧 chore ♻️ refactor 🧪 test 📝 docs        |
| PR body          | blocks: status · Problem · Solution · AC + proof · history · Before\|After · Risk — `super-board-pr-body.sh` |
| Ticket           | Problem · Context · Fix · AC · Risk · Blocked by → `docs/agents/issue-tracker.md`                            |
| Comment          | `[role] [label] status` · Did · ✅ Done · ❌ Not done · Next · ≤ 8 lines                                     |
| PR author notes  | file + critical inline review comments: Purpose · What changed · Why it matters → `pr-author-notes.md`       |

- NEVER chain steps with arrows. One step per line, lettered under Where.
- NEVER link screenshots. Embed a raw URL pinned to a sha.
- DON'T repeat file lists in status comments. DON'T write "Not verified" or "Next" in a PR body.

<!-- super-board:end -->
