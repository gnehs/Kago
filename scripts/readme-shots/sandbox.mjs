// The sandbox: the web interface is built once, then each data folder gets a server of its own that is stopped after use.
import { execFileSync, spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readdirSync } from "node:fs";
import { createServer } from "node:net";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";

export const REPO = join(import.meta.dirname, "../..");
// A test account that exists only in this sandbox.
const ADMIN = { email: "admin@example.test", password: "sandbox-test-password-1" };
/** playwright-core is not a dependency of the project: it is taken from PLAYWRIGHT_CORE, the project, or what npx has fetched. */
function playwright() {
  const cache = join(homedir(), ".npm/_npx");
  const places = [process.env.PLAYWRIGHT_CORE, REPO, ...(existsSync(cache) ? readdirSync(cache).map((name) => join(cache, name)) : [])].filter(Boolean);
  for (const place of places) {
    try { return createRequire(join(place, "node_modules/"))("playwright-core"); } catch { /* not in this one */ }
  }
  throw new Error("playwright-core was not found. Run `npx -y playwright-core --version` once, or set PLAYWRIGHT_CORE to a folder whose node_modules holds it.");
}
const { chromium } = playwright();
/** The "now" on screen. The page's clock is moved back as a whole, and timers run as usual. */
export const NOW = Date.parse("2026-10-08T15:20:00+08:00");

export function buildWeb(out) {
  execFileSync("./node_modules/.bin/vite", ["build", "--outDir", out, "--emptyOutDir", "--logLevel", "error"], { cwd: join(REPO, "apps/web"), stdio: "inherit" });
}

const freePort = () => new Promise((done) => { const probe = createServer().listen(0, () => { const { port } = probe.address(); probe.close(() => done(port)); }); });

const running = new Set();
const halt = (child) => { try { process.kill(-child.pid, "SIGTERM"); } catch { /* already gone */ } };
export const stopAll = () => running.forEach(halt);
process.on("exit", stopAll);
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1));

export async function startServer(name, folder, web) {
  const port = await freePort();
  const appData = join(folder, "app-data");
  mkdirSync(appData, { recursive: true });
  const child = spawn("./node_modules/.bin/tsx", ["src/main.ts"], {
    cwd: join(REPO, "apps/server"), detached: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, TZ: "Asia/Taipei", DATA_DIR: join(folder, "data"), APP_DATA_DIR: appData, PORT: String(port), WEB_DIST_DIR: web, ADMIN_EMAIL: ADMIN.email, ADMIN_PASSWORD: ADMIN.password }
  });
  running.add(child);
  const log = createWriteStream(join(folder, "server.log"));
  child.stdout.pipe(log); child.stderr.pipe(log);
  const exited = new Promise((done) => child.once("exit", done));
  for (let i = 0; ; i++) {
    if (child.exitCode !== null || i > 120) throw new Error(`The server did not start, see ${join(folder, "server.log")}`);
    if (await fetch(`http://127.0.0.1:${port}/api/health`).then(() => true, () => false)) break;
    await new Promise((done) => setTimeout(done, 250));
  }
  return { url: `http://${name}.localhost:${port}`, appData, stop: async () => { halt(child); await exited; running.delete(child); } };
}

let browser;
export const closeBrowser = () => browser?.close();

/** A signed-in browser context; `call` talks to the API and throws when a request fails. */
export async function signIn(server, { locale, viewport, scale = 2 }) {
  browser ??= await chromium.launch({ channel: "chrome", args: ["--autoplay-policy=no-user-gesture-required"] });
  const context = await browser.newContext({ baseURL: server.url, viewport, deviceScaleFactor: scale, locale, timezoneId: "Asia/Taipei", extraHTTPHeaders: { "x-kago-csrf": "1" } });
  const call = async (method, path, data) => {
    const answer = await context.request.fetch(path, { method, data });
    if (!answer.ok()) throw new Error(`${method} ${path}: ${answer.status()} ${await answer.text()}`);
    return answer.json();
  };
  await call("POST", "/api/auth/login", ADMIN);
  await context.addInitScript((shift) => {
    const Real = Date;
    globalThis.Date = class extends Real {
      constructor(...args) { if (args.length) super(...args); else super(Real.now() + shift); }
      static now() { return Real.now() + shift; }
    };
  }, NOW - Date.now());
  return { context, call, close: () => context.close() };
}
