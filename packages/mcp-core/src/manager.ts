import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { McpServerConfig } from "./config.ts";
import { withRetry, type CallKind } from "./safety.ts";

export interface McpServerInfo {
  id: string;
  label: string;
  transport: McpServerConfig["transport"] | "local";
}

/** An MCP server that runs inside this process (e.g. the built-in Odoo server), reached over an in-memory pair. */
export interface LocalMcpServer {
  connect(transport: Transport): Promise<void>;
  close(): Promise<void>;
}

interface LocalEntry {
  id: string;
  label: string;
  create: () => LocalMcpServer;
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

  private servers: McpServerConfig[];
  private locals = new Map<string, LocalEntry>();

  constructor(servers: McpServerConfig[]) {
    this.servers = [...servers];
  }

  has(serverId: string): boolean {
    return this.locals.has(serverId) || this.servers.some((s) => s.id === serverId);
  }

  /**
   * Add a server, or replace the one with the same id (e.g. the user reconnected
   * Odoo with new credentials). An open client for the old config is closed.
   */
  async upsertServer(server: McpServerConfig): Promise<void> {
    await this.disconnect(server.id);
    this.locals.delete(server.id);
    this.servers = [...this.servers.filter((s) => s.id !== server.id), server];
  }

  /** Add or replace an in-process server. `create` runs on each (re)connect. */
  async upsertLocalServer(id: string, label: string, create: () => LocalMcpServer): Promise<void> {
    await this.disconnect(id);
    this.servers = this.servers.filter((s) => s.id !== id);
    this.locals.set(id, { id, label, create });
  }

  async removeServer(serverId: string): Promise<void> {
    await this.disconnect(serverId);
    this.locals.delete(serverId);
    this.servers = this.servers.filter((s) => s.id !== serverId);
  }

  private async disconnect(serverId: string): Promise<void> {
    const pending = this.clients.get(serverId);
    this.clients.delete(serverId);
    this.tools.delete(serverId);
    if (pending) await pending.then((c) => c.close()).catch(() => undefined);
  }

  list(): McpServerInfo[] {
    return [
      ...this.servers.map(({ id, label, transport }) => ({ id, label, transport })),
      ...[...this.locals.values()].map(({ id, label }) => ({ id, label, transport: "local" as const })),
    ];
  }

  private config(serverId: string): McpServerConfig {
    const server = this.servers.find((s) => s.id === serverId);
    if (!server) throw new UnknownServerError(serverId);
    return server;
  }

  private connect(serverId: string): Promise<Client> {
    const existing = this.clients.get(serverId);
    if (existing) return existing;
    const local = this.locals.get(serverId);
    const server = local ? null : this.config(serverId);
    const pending = (async () => {
      const client = new Client({ name: "unify-ops", version: "0.1.0" });
      if (local) {
        const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
        await local.create().connect(serverSide);
        await client.connect(clientSide);
        return client;
      }
      if (!server) throw new UnknownServerError(serverId);
      const transport =
        server.transport === "stdio"
          ? new StdioClientTransport({ command: server.command, args: server.args, env: server.env })
          : new StreamableHTTPClientTransport(new URL(server.url), {
              requestInit: { headers: server.headers },
            });
      await client.connect(transport);
      return client;
    })();
    // Only forget this attempt: a reconnect may already have stored a newer one.
    pending.catch(() => {
      if (this.clients.get(serverId) === pending) this.clients.delete(serverId);
    });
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
