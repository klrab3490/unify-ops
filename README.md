<div align="center">

<img src="apps/desktop/static/icon.png" alt="Unify Ops logo" width="112" />

# Unify Ops

**Day-to-day finance operations for Odoo, in one app.**

Statements of account, customer balances, unmapped payments, price lists and product
reports, read live from your Odoo and kept ready to open instantly.

[![CI](https://github.com/klrab3490/unify-ops/actions/workflows/ci.yml/badge.svg)](https://github.com/klrab3490/unify-ops/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/klrab3490/unify-ops?include_prereleases&sort=semver)](https://github.com/klrab3490/unify-ops/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A522.18-339933?logo=node.js&logoColor=white)](package.json)
[![M8ven Score](https://m8ven.ai/badge/mcp/klrab3490/unify-ops)](https://m8ven.ai/mcp/klrab3490/unify-ops?s=readme)
[![M8ven Tool Check](https://img.shields.io/badge/M8ven-Tool%20Check-2e7d5b)](https://m8ven.ai/api/mcp/tool-check)

[Download](#download) &nbsp;|&nbsp; [Getting started](#getting-started) &nbsp;|&nbsp; [Configuration](#configuration) &nbsp;|&nbsp; [Contributing](CONTRIBUTING.md) &nbsp;|&nbsp; [Report a bug](https://github.com/klrab3490/unify-ops/issues/new/choose)

</div>

## Why Unify Ops

Odoo holds the numbers, but chasing balances means hopping between reports, filters and
email templates. Unify Ops puts that work on one screen: who owes what and for how long,
which payments aren't matched yet, and which customers are paying the wrong price. It
connects through a built-in MCP server, keeps a temporary copy of what it fetched so pages
open instantly, and refreshes everything each morning.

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

## Download

| Platform | How to run |
| --- | --- |
| Windows | Installer (`.exe`) from the [latest release](https://github.com/klrab3490/unify-ops/releases) |
| Linux | `.AppImage` from the [latest release](https://github.com/klrab3490/unify-ops/releases): `chmod +x` it, then run |
| Any OS, in the browser | The server image `ghcr.io/klrab3490/unify-ops-server` ([Docker](#server-docker)) |
| macOS | Not packaged yet; run [from source](#getting-started) |

The installers aren't code-signed yet, so Windows shows "Windows protected your PC" on first
launch: choose **More info → Run anyway**.

## Getting started

Requirements: Node.js 22.18 or later and pnpm (the version is pinned in `package.json`).

```sh
pnpm install
pnpm server                     # API on http://127.0.0.1:4100
BACKEND_URL=http://127.0.0.1:4100 pnpm dev   # UI on http://localhost:3000
```

Open the UI, choose **Data sources**, and add your Odoo connection (URL, database, email and
an API key from *Odoo → My profile → Account security*).

### Desktop app from source

```sh
pnpm build
pnpm desktop
```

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

## Support

- Questions and ideas: [Discussions](https://github.com/klrab3490/unify-ops/discussions)
- Bugs and feature requests: [Issues](https://github.com/klrab3490/unify-ops/issues/new/choose)
- Security problems: report privately, see [SECURITY.md](SECURITY.md)

## License

[MIT](LICENSE) © [Rahul A B](https://github.com/klrab3490)
