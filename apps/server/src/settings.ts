import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { parseServerConfig, type ServerConfig } from "@unify-ops/mcp-core";

export interface Settings {
  host: string;
  port: number;
  /** When set, every /api request except /api/health must send `Authorization: Bearer <token>`. */
  apiToken?: string;
  /** Allowed browser origins (the UI). Empty means same-origin only. */
  corsOrigins: string[];
  dataDir: string;
  config: ServerConfig;
}

export function loadSettings(env: NodeJS.ProcessEnv = process.env): Settings {
  const dataDir = path.resolve(env.UNIFY_DATA_DIR ?? "./data");
  const configPath = env.UNIFY_CONFIG ?? path.join(dataDir, "config.json");
  const raw = existsSync(configPath) ? JSON.parse(readFileSync(configPath, "utf8")) : {};
  return {
    // Loopback by default: a dedicated server must opt in to listening on the network.
    host: env.HOST ?? "127.0.0.1",
    port: Number(env.PORT ?? 4100),
    apiToken: env.UNIFY_API_TOKEN || undefined,
    corsOrigins: (env.UNIFY_CORS_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    dataDir,
    config: parseServerConfig(raw),
  };
}
