# Unify Ops

One place for the day-to-day finance work in Odoo: statements of account, customer
balances, unmapped payments, price lists and product reports. Unify Ops connects to your
Odoo through a built-in MCP server, keeps a temporary copy of what it fetched so pages open
instantly, and refreshes everything each morning.

It runs as a desktop app (Windows, Linux) or as a server you open in the browser.

## Features

- **Summary**: sales, purchases and balances by month or year.
- **Statements of account (SOA)**: debtors and creditors, overdue age, a monthly breakdown with
  running totals and invoice detail, and statement emails sent with your own Odoo templates.
- **Customers**: every company, marked Client or Vendor, with a CSV export.
- **Unmapped payments**: received payments not yet matched to invoices, with suggested matches.
- **Price lists and product report**: compare prices across customers and audit invoiced prices.
- **Data sources**: Odoo (built in), plus Zoho, PostgreSQL and BigQuery connections.
- **Daily refresh**: fetches fresh data at 08:00 (configurable) and catches up after sleep or downtime.

## How it fits together

```
apps/ui        Next.js interface; proxies /api to the server
apps/server    Fastify API, built-in Odoo MCP server, temporary storage, daily refresh
apps/desktop   Electron app that bundles the server and the UI
packages/mcp-core  MCP client manager shared by the server
```

Your Odoo address, database, email and API key stay on the machine running the server,
in its data folder, readable only by that user.

## Getting started

Requirements: Node.js 22.18 or later and pnpm (the version is pinned in `package.json`).

```sh
pnpm install
pnpm server                     # API on http://127.0.0.1:4100
BACKEND_URL=http://127.0.0.1:4100 pnpm dev   # UI on http://localhost:3000
```

Open the UI, choose **Data sources**, and add your Odoo connection (URL, database, email and
an API key from *Odoo → My profile → Account security*).

### Desktop app

```sh
pnpm build
pnpm desktop
```

Installers are attached to each [GitHub release](https://github.com/klrab3490/unify-ops/releases).
They aren't code-signed yet, so the first launch shows a warning: on Windows choose
**More info → Run anyway**.

### Server (Docker)

```sh
docker build -f apps/server/Dockerfile -t unify-ops-server .
docker run -p 4100:4100 -v unify-data:/data -e UNIFY_API_TOKEN=change-me unify-ops-server
```

Tagged releases also publish the image to `ghcr.io/klrab3490/unify-ops-server`.

## Configuration

Server (`apps/server`):

| Variable | Default | What it does |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Address to listen on |
| `PORT` | `4100` | Port to listen on |
| `UNIFY_DATA_DIR` | `./data` | Where sources, settings and the temporary copies are kept |
| `UNIFY_CONFIG` | `<data dir>/config.json` | Extra MCP servers |
| `UNIFY_API_TOKEN` | none | When set, every API call needs `Authorization: Bearer <token>` |
| `UNIFY_CORS_ORIGINS` | none | Comma-separated origins allowed to call the API directly |
| `UNIFY_DAILY_REFRESH` | `08:00` | Time of the daily refresh in server local time (set `TZ`), or `off` |
| `UNIFY_LEGACY_ODOO_URL` | none | Optional older Odoo Ops backend for pages not yet moved over |
| `UNIFY_LEGACY_ODOO_API_KEY` | none | Its API key |

UI (`apps/ui`):

| Variable | What it does |
| --- | --- |
| `BACKEND_URL` | Address of the server, for example `http://127.0.0.1:4100` |
| `UNIFY_API_TOKEN` | Sent to the server when it requires a token |
| `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD` | Optional Cloudflare Access check on every request |

## Development

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

See [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

## Security

Please report vulnerabilities privately; see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © Rahul A B
