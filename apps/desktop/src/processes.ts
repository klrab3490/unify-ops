import { app, utilityProcess, type UtilityProcess } from "electron";
import { createWriteStream, mkdirSync, type WriteStream } from "node:fs";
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

/** Folder and file the background services' output is written to, fresh on every launch. */
export const logsDir = () => path.join(app.getPath("userData"), "logs");
export const serviceLogPath = () => path.join(logsDir(), "services.log");

let log: WriteStream | null = null;
function serviceLog(): WriteStream {
  if (!log) {
    mkdirSync(logsDir(), { recursive: true });
    log = createWriteStream(serviceLogPath(), { flags: "w" });
    log.write(`Unify Ops ${app.getVersion()} on ${process.platform} ${process.arch}, started ${new Date().toISOString()}\n`);
  }
  return log;
}

interface Service {
  name: string;
  child: UtilityProcess;
  /** Exit code once the process has stopped. */
  exitCode: number | null;
  /** The last lines it printed, for error messages. */
  tail: string[];
}

const TAIL_LINES = 15;

/** Run a bundled Node script in an Electron utility process; it dies with the app. */
export function startNodeService(name: string, script: string, env: Record<string, string>): Service {
  const child = utilityProcess.fork(script, [], {
    serviceName: name,
    cwd: path.dirname(script),
    env: { ...process.env, ...env, NODE_ENV: "production" },
    stdio: "pipe",
  });
  const svc: Service = { name, child, exitCode: null, tail: [] };
  const out = (d: Buffer) => {
    const text = String(d);
    process.stdout.write(`[${name}] ${text}`);
    serviceLog().write(`[${name}] ${text}`);
    svc.tail.push(...text.split(/\r?\n/).filter(Boolean));
    if (svc.tail.length > TAIL_LINES) svc.tail.splice(0, svc.tail.length - TAIL_LINES);
  };
  child.stdout?.on("data", out);
  child.stderr?.on("data", out);
  child.on("exit", (code) => {
    svc.exitCode = code;
    serviceLog().write(`[${name}] exited with code ${code}\n`);
  });
  return svc;
}

/**
 * Waits until the service answers over HTTP. Fails straight away if it stops while starting,
 * with its last output, rather than waiting out the timeout. Slow PCs (and antivirus scanning
 * the bundled files on first launch) can take well over 30 seconds, hence the long default.
 */
export async function waitForService(svc: Service, url: string, timeoutMs = 120_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    if (svc.exitCode !== null) {
      const tail = svc.tail.length ? `\n\nLast output:\n${svc.tail.join("\n")}` : "";
      throw new Error(`The ${svc.name} service stopped while starting (exit code ${svc.exitCode}).${tail}`);
    }
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5_000) });
      if (res.status < 500) return;
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = err;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(
    `The ${svc.name} service didn't answer within ${Math.round(timeoutMs / 1000)} seconds (${String(lastError ?? "no response")}).`,
  );
}
