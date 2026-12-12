import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";

/** A browser against an injected app: it keeps its cookies and sends the CSRF header on every change. */
export function client(app) {
  let cookie = "";
  async function request(method, url, body, options = {}) {
    const headers = { accept: options.accept ?? "application/json", ...(cookie ? { cookie } : {}), ...options.headers };
    let payload;
    if (body !== undefined) {
      payload = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
      headers["content-type"] = options.contentType ?? "application/json";
    }
    if (method !== "GET") headers["x-kago-csrf"] = "1";
    const response = await app.inject({ method, url, headers, payload });
    const values = response.headers["set-cookie"];
    for (const value of Array.isArray(values) ? values : values ? [values] : []) {
      const pair = value.split(";", 1)[0];
      if (!pair) continue;
      const [name] = pair.split("=");
      cookie = cookie.split("; ").filter((item) => item && !item.startsWith(`${name}=`)).concat(pair).join("; ");
    }
    const json = String(response.headers["content-type"] ?? "").includes("application/json") && response.payload ? JSON.parse(response.payload) : null;
    return { statusCode: response.statusCode, headers: response.headers, payload: response.payload, raw: response.rawPayload, json };
  }
  return {
    get: (url, options) => request("GET", url, undefined, options),
    post: (url, body, options) => request("POST", url, body, options),
    put: (url, body, options) => request("PUT", url, body, options),
    patch: (url, body, options) => request("PATCH", url, body, options),
    delete: (url, options) => request("DELETE", url, undefined, options),
    multipart: (url, fields) => {
      const boundary = `kago-test-${Date.now()}`;
      return request("POST", url, multipartPayload(boundary, fields), { contentType: `multipart/form-data; boundary=${boundary}` });
    }
  };
}

function multipartPayload(boundary, fields) {
  const chunks = [];
  for (const [name, value] of Object.entries({ rootSlug: fields.rootSlug, path: fields.path })) {
    chunks.push(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`);
  }
  chunks.push(
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="file"; filename="${fields.filename}"\r\n` +
    "Content-Type: text/plain\r\n\r\n" +
    `${fields.content}\r\n`
  );
  chunks.push(`--${boundary}--\r\n`);
  return Buffer.from(chunks.join(""), "utf8");
}

/** The environment every suite hands `buildApp`: its own folders, a fixed secret, no port. */
export function testEnv(fixture, overrides = {}) {
  return { port: 0, dataDir: fixture.dataDir, appDataDir: fixture.appDataDir, sessionSecret: "kago-test-session-secret", ...overrides };
}

/** Creates the first account, which is the administrator, and signs `api` in as it. */
export async function setupAdmin(api, displayName = "Test Admin") {
  const response = await api.post("/api/auth/setup", { email: "admin@example.test", password: "fake-admin-password-123", displayName });
  assert.equal(response.statusCode, 200);
  return response;
}

/** Builds the compiled app over `fixture` and signs an administrator in; the app is closed again if that fails. */
export async function startServer(fixture, displayName) {
  const { buildApp } = await import("../dist/app.js");
  const app = await buildApp(testEnv(fixture));
  try {
    await app.ready();
    const admin = client(app);
    await setupAdmin(admin, displayName);
    return { app, admin };
  } catch (error) {
    await app.close();
    throw error;
  }
}

export async function waitTask(api, taskId) {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const task = await api.get(`/api/tasks/${taskId}`);
    if (["done", "failed", "cancelled", "interrupted"].includes(task.json.status)) return task.json;
    await sleep(50);
  }
  throw new Error(`Task ${taskId} did not finish`);
}

/** Asks `read` again until it gives something other than null or false, for what is settled by the server after the request that caused it has answered. */
export async function waitFor(read, what = "the condition") {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const value = await read();
    if (value) return value;
    await sleep(25);
  }
  throw new Error(`Gave up waiting for ${what}`);
}
