# FinScope

Personal finance records for a single owner: cash, everyday activity and ETF holdings.

| Area                                               | Where              |
| -------------------------------------------------- | ------------------ |
| API (Fastify, Drizzle, PostgreSQL, Supabase auth)  | `apps/api`         |
| Web app                                            | `apps/web`         |
| Shared packages                                    | `packages`         |
| Database migrations, applied by the API on startup | `apps/api/drizzle` |

## Read first

- [Product requirements](../product-requirements.md)
- [Architecture](../architecture.md)
- [Testing and verification](../standards/testing.md)
- [Deployment](../deployment.md)
- [Glossary](../../GLOSSARY.md)

## Branches

Board work merges into `staging`. `main` deploys to production.
