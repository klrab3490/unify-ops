import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { McpServerConfig } from "./config.ts";
import { withRetry, type CallKind } from "./safety.ts";

export interface McpServerInfo {
  id: string;
  label: string;
  transport: McpServerConfig["transport"];
}

export interface ToolInfo {
  serverId: string;
  name: string;
  description?: string;
  /** From the tool's MCP annotations; tools not marked read-only are treated as writes. */
  readOnly: boolean;
}

/**
 * Holds one MCP client per configured server (Odoo, Zoho, ...) and routes tool
 * calls through the shared safety rules. Used only by apps/server, never by the
 * UI, so credentials stay on the backend.
 */
export class McpClientManager {
  private clients = new Map<string, Promise<Client>>();
  private tools = new Map<string, ToolInfo[]>();

  private readonly servers: McpServerConfig[];

  constructor(servers: McpServerConfig[]) {
    this.servers = servers;
  }

  list(): McpServerInfo[] {
    return this.servers.map(({ id, label, transport }) => ({ id, label, transport }));
  }

  private config(serverId: string): McpServerConfig {
    const server = this.servers.find((s) => s.id === serverId);
    if (!server) throw new UnknownServerError(serverId);
    return server;
  }

  private connect(serverId: string): Promise<Client> {
    const existing = this.clients.get(serverId);
    if (existing) return existing;
    const server = this.config(serverId);
    const pending = (async () => {
      const client = new Client({ name: "unify-ops", version: "0.1.0" });
      const transport =
        server.transport === "stdio"
          ? new StdioClientTransport({ command: server.command, args: server.args, env: server.env })
          : new StreamableHTTPClientTransport(new URL(server.url), {
              requestInit: { headers: server.headers },
            });
      await client.connect(transport);
      return client;
    })();
    pending.catch(() => this.clients.delete(serverId));
    this.clients.set(serverId, pending);
    return pending;
  }

  async listTools(serverId: string): Promise<ToolInfo[]> {
    const client = await this.connect(serverId);
    const { tools } = await withRetry("read", () => client.listTools());
    const infos = tools.map((t) => ({
      serverId,
      name: t.name,
      description: t.description,
      readOnly: t.annotations?.readOnlyHint === true,
    }));
    this.tools.set(serverId, infos);
    return infos;
  }

  /**
   * Call a tool. Whether it may be retried is decided here from the tool's own
   * annotations, never by the caller, so a write cannot be retried by mistake.
   */
  async callTool(serverId: string, name: string, args: Record<string, unknown>) {
    const tools = this.tools.get(serverId) ?? (await this.listTools(serverId));
    const tool = tools.find((t) => t.name === name);
    if (!tool) throw new UnknownToolError(serverId, name);
    const kind: CallKind = tool.readOnly ? "read" : "write";
    const client = await this.connect(serverId);
    return withRetry(kind, () => client.callTool({ name, arguments: args }));
  }

  async close(): Promise<void> {
    const clients = await Promise.allSettled([...this.clients.values()]);
    await Promise.allSettled(
      clients.flatMap((r) => (r.status === "fulfilled" ? [r.value.close()] : [])),
    );
    this.clients.clear();
    this.tools.clear();
  }
}

export class UnknownServerError extends Error {
  constructor(serverId: string) {
    super(`Unknown MCP server: ${serverId}`);
    this.name = "UnknownServerError";
  }
}

export class UnknownToolError extends Error {
  constructor(serverId: string, name: string) {
    super(`Unknown tool '${name}' on MCP server '${serverId}'`);
    this.name = "UnknownToolError";
  }
}
