import { z } from "zod";

/**
 * How the desktop app reaches the backend (apps/server).
 * - "local": the app starts the server on this machine (single user; keys stay here).
 * - "server": the app connects to a dedicated Unify Ops server at `serverUrl`.
 */
export const ConnectionModeSchema = z.enum(["local", "server"]);
export type ConnectionMode = z.infer<typeof ConnectionModeSchema>;

/** One MCP server the backend connects to (Odoo, Zoho, ...). */
export const McpServerConfigSchema = z.discriminatedUnion("transport", [
  z.object({
    id: z.string().min(1),
    label: z.string().min(1),
    transport: z.literal("stdio"),
    command: z.string().min(1),
    args: z.array(z.string()).default([]),
    env: z.record(z.string(), z.string()).default({}),
  }),
  z.object({
    id: z.string().min(1),
    label: z.string().min(1),
    transport: z.literal("http"),
    url: z.url(),
    headers: z.record(z.string(), z.string()).default({}),
  }),
]);
export type McpServerConfig = z.infer<typeof McpServerConfigSchema>;

export const ServerConfigSchema = z.object({
  mcpServers: z.array(McpServerConfigSchema).default([]),
});
export type ServerConfig = z.infer<typeof ServerConfigSchema>;

export function parseServerConfig(input: unknown): ServerConfig {
  return ServerConfigSchema.parse(input ?? {});
}
