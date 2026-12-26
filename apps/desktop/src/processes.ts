import { app, utilityProcess, type UtilityProcess } from "electron";
import { createServer } from "node:net";
import path from "node:path";

export function resourcesDir(): string {
  // Packaged: resources/{server,ui}. Dev: the sibling workspace build outputs.
  return app.isPackaged ? process.resourcesPath : path.resolve(__dirname, "..", ".resources");
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const address = srv.address();
      srv.close(() => (typeof address === "object" && address ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

export async function waitForHttp(url: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return;
    } catch (err) {
      lastError = err;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}: ${String(lastError ?? "no response")}`);
}

/** Run a bundled Node script in an Electron utility process; it dies with the app. */
export function startNodeService(name: string, script: string, env: Record<string, string>): UtilityProcess {
  const child = utilityProcess.fork(script, [], {
    serviceName: name,
    cwd: path.dirname(script),
    env: { ...process.env, ...env, NODE_ENV: "production" },
    stdio: "pipe",
  });
  child.stdout?.on("data", (d) => process.stdout.write(`[${name}] ${d}`));
  child.stderr?.on("data", (d) => process.stderr.write(`[${name}] ${d}`));
  return child;
}
