# Contributing

Thanks for helping improve Unify Ops. Bug reports, ideas and pull requests are all welcome.

## Before you start

- For anything bigger than a small fix, open an issue first so we can agree on the approach.
- Check existing issues and pull requests to avoid duplicate work.

## Setup

```sh
pnpm install
pnpm server     # API on :4100
BACKEND_URL=http://127.0.0.1:4100 pnpm dev
```

Test against a demo or staging Odoo database, never your production data. Tests use
fake Odoo responses and must not need a real connection.

## Making a change

1. Create a branch from `main`.
2. Keep the change focused; one topic per pull request.
3. Add or update tests for behaviour you change.
4. Run the checks:

   ```sh
   pnpm typecheck && pnpm lint && pnpm test && pnpm build
   ```

5. Write commit messages in the [Conventional Commits](https://www.conventionalcommits.org/)
   style, for example `fix(server): keep the daily refresh after sleep`.
6. Open a pull request and fill in the template.

## Guidelines

- **Dependencies**: pin exact versions, and only add releases that are at least two weeks old.
- **Secrets and customer data**: never commit API keys, database names, or real customer
  names, emails or amounts. Use made-up data such as `example.com` in tests and fixtures.
- **Odoo writes**: anything that changes data in Odoo must go through a page that checks
  what is allowed, never through the generic tool route.
- **UI**: use the shadcn/ui components in `apps/ui/src/components/ui` and sentence case
  for labels.

## Code of conduct

By taking part you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
