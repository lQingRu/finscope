# Pre-flight readiness

## Credentials

- [x] GitHub sign-in with `repo` and `project` access
- [x] Database: tests use a throwaway PostgreSQL container, so no stored credential is needed
- [x] Google and Supabase sign-in: not needed for automated checks, which fixture auth and API responses (issues #38, #39, #40, #41, #15)

## Tools

- [x] `gh` CLI
- [x] Node 26
- [x] Docker running, with the `postgres:17-bookworm` image
- [x] Google Chrome for browser tests (`FINSCOPE_BROWSER_CHANNEL=chrome`)

## Environment

- [x] CI passing on `main`
- [ ] `staging` contains the latest `main` (5 commits behind on 2027-01-01): `git push origin main:staging`
