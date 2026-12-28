import { buildApp } from "./app.ts";
import { startDailyRefresh } from "./daily-refresh.ts";
import { loadSettings } from "./settings.ts";

const settings = loadSettings();

const loopback = settings.host === "127.0.0.1" || settings.host === "::1" || settings.host === "localhost";
if (!loopback && !settings.apiToken) {
  console.error(`Refusing to listen on ${settings.host} without UNIFY_API_TOKEN. Set a token for a network-facing server.`);
  process.exit(1);
}

const app = await buildApp(settings);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    app.close().finally(() => process.exit(0));
  });
}

await app.listen({ host: settings.host, port: settings.port });

// Re-fetch every tab's data from Odoo each morning (UNIFY_DAILY_REFRESH, default 08:00).
startDailyRefresh(app, { at: settings.dailyRefresh, dataDir: settings.dataDir, apiToken: settings.apiToken, warmer: app.warmer });
