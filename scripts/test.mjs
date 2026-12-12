import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

// Runs every package's test:* script, so adding one needs no edit here, and fails when a test file belongs to none.
// Skipped on purpose: test:remote needs rclone and a real remote.
const skipped = new Set(["test:remote"]);
// Not tests: shared helpers and fixtures that the suites load.
const notTests = new Set(["helpers.mjs", "build.mjs", "recording.mjs"]);
const root = path.resolve(import.meta.dirname, "..");
const orphans = [];
const suites = new Set();

for (const group of ["apps", "packages", "plugins"]) {
  for (const entry of readdirSync(path.join(root, group), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(root, group, entry.name);
    const testScripts = Object.entries(JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")).scripts ?? {})
      .filter(([name]) => name.startsWith("test:"));
    for (const [name] of testScripts) if (!skipped.has(name)) suites.add(name);
    const scripts = testScripts.map(([, command]) => command).join("\n");
    for (const folder of ["test", "scripts"]) {
      let files;
      try {
        files = readdirSync(path.join(dir, folder));
      } catch {
        continue;
      }
      for (const file of files) {
        const wanted = folder === "test" ? file.endsWith(".mjs") : /^test-.*\.mjs$/.test(file);
        if (!wanted || notTests.has(file)) continue;
        const relative = `${folder}/${file}`;
        const globs = scripts.match(new RegExp(`${folder}/\\S*\\*\\S*`, "g")) ?? [];
        const named = scripts.includes(relative) || globs.some((glob) => new RegExp(`^${glob.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*")}$`).test(relative));
        if (!named) orphans.push(`${group}/${entry.name}/${relative}`);
      }
    }
  }
}

if (orphans.length > 0) {
  console.error(`No test:* script runs these files:\n${orphans.map((file) => `  ${file}`).join("\n")}`);
  process.exit(1);
}

// The server compiles once here, because suites running side by side each compiling into one dist let one import a
// file another was halfway through writing. pnpm -r leaves out the root package, so the root's own scripts don't rerun.
const run = (args, env = {}) => {
  const { status } = spawnSync("pnpm", args, { cwd: root, stdio: "inherit", env: { ...process.env, ...env } });
  if (status !== 0) process.exit(status ?? 1);
};
run(["--filter", "@kago/server", "build"]);
run(["-r", "--no-bail", "--if-present", "run", `/^(?:${[...suites].join("|")})$/`], { KAGO_SERVER_BUILT: "1" });
