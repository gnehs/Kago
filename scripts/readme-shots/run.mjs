// Retakes the README screenshots and the preview pictures from an empty sandbox, and writes them over the ones in the project:
//   pnpm screenshots                       all of them, about three minutes
//   pnpm screenshots --only=hero,og        some of hero, video, shares, permissions, dark, og
//   pnpm screenshots --out=/some/folder    into another folder, to compare before replacing
// Needs Google Chrome, ffmpeg (with libx264 and libx265), ImageMagick, sqlite3, zip and curl, and playwright-core (see sandbox.mjs).
// The photos are credited in docs/screenshots/CREDITS.md: change the two together.
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildData, buildOgData, CACHE, OG, origin, preparePhotos, prepareVideos, WORDS } from "./material.mjs";
import { buildWeb, closeBrowser, NOW, REPO, signIn, startServer, stopAll } from "./sandbox.mjs";
import { savePicture, settle } from "./page.mjs";
import { SHOTS } from "./shots.mjs";
import { shootOg } from "./og.mjs";

const option = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const OUT = option("out") ? resolve(option("out")) : REPO;
const WORK = join(tmpdir(), "kago-readme-shots");
const only = option("only")?.split(",");
const wanted = (name) => !only || only.includes(name);
const step = (text) => console.log(`[${new Date().toTimeString().slice(0, 8)}] ${text}`);

async function seed(api, lang, photos, appData) {
  const { call } = api;
  const w = WORDS[lang];
  const roots = await call("GET", "/api/roots");
  const list = roots.roots ?? roots;
  const root = Object.fromEntries(["documents", "downloads", "photos", "videos"].map((key) => [key, list.find((entry) => entry.name.normalize("NFC") === w[key])]));
  const tag = (entry, path, colors) => call("PUT", "/api/fs/tags", { rootSlug: entry.slug, path, tags: colors.map((color) => ({ name: TAGS[lang][color], color })) });
  for (const photo of photos) if (photo.tags.length) await tag(root.photos, `/${w.album}/${photo[lang]}.jpg`, photo.tags);
  await tag(root.videos, `/${w.home}/${w.trip}.mkv`, ["red"]);
  await tag(root.documents, `/${w.taxes}`, ["orange"]);

  await call("PATCH", "/api/settings", { theme: "light", locale: lang === "zh" ? "zh-TW" : "en" });
  const me = (await call("GET", "/api/users"))[0];
  await call("PATCH", `/api/users/${me.id}`, { displayName: "Kago" });
  const people = {};
  for (const name of ["mia", "leo"]) people[name] = await call("POST", "/api/users", { email: `${name}@example.test`, password: "sandbox-test-password-1", displayName: name[0].toUpperCase() + name.slice(1) });
  const group = await call("POST", "/api/groups", { name: w.group });
  for (const person of Object.values(people)) await call("POST", `/api/groups/${group.id}/members`, { userId: person.id });
  await call("PUT", "/api/permissions", { principalType: "group", principalId: group.id, rootId: root.photos.id, level: "view" });
  await call("PUT", "/api/permissions", { principalType: "user", principalId: people.mia.id, rootId: root.photos.id, level: "edit" });

  const day = 86_400;
  const share = (data, more) => call("POST", "/api/shares", { ...data, ...more });
  const zip = await share({ rootSlug: root.downloads.slug, path: `/${w.zip}`, mode: "download" });
  const box = await share({ rootSlug: root.downloads.slug, path: "/", mode: "upload_only", password: "sandbox-test-password-1" });
  const view = await share({ rootSlug: root.videos.slug, path: `/${w.home}/${w.aurora}`, mode: "view_only", maxDownloads: 10 });
  // The server keeps real time while the page shows NOW, so the times go straight into the database.
  const now = Math.floor(NOW / 1000);
  const db = join(appData, readdirSync(appData, { recursive: true }).find((name) => /\.(db|sqlite3?)$/.test(name)));
  const sql = [[view.id, now - 2 * day, "NULL"], [box.id, now - day, "NULL"], [zip.id, now - 3600, now + 7 * day]]
    .map(([id, made, expires]) => `UPDATE share_links SET created_at=${made}, updated_at=${made}, expires_at=${expires} WHERE id='${id}';`).join("");
  execFileSync("sqlite3", [db, sql]);

  return root;
}
const TAGS = { en: { red: "Red", orange: "Orange", yellow: "Yellow", green: "Green", blue: "Blue" }, zh: { red: "紅色", orange: "橙色", yellow: "黃色", green: "綠色", blue: "藍色" } };

async function main() {
  rmSync(WORK, { recursive: true, force: true });
  mkdirSync(WORK, { recursive: true });
  step("photos");
  const photos = preparePhotos(join(WORK, "photos"));
  const shots = Object.entries(SHOTS).filter(([name]) => wanted(name));
  if (shots.length) { step("videos (4K HEVC, about a minute)"); prepareVideos(join(WORK, "videos"), photos); }
  step("building the web interface");
  const web = join(WORK, "web-dist");
  buildWeb(web);
  const made = [];

  if (shots.length) for (const lang of ["en", "zh"]) {
    step(`sandbox ${lang}`);
    const folder = join(WORK, lang);
    buildData(join(folder, "data"), lang, photos, join(WORK, "videos"));
    const server = await startServer(`kago-readme-${lang}`, folder, web);
    const setup = await signIn(server, { locale: WORDS[lang].locale, viewport: { width: 1440, height: 900 } });
    const root = await seed(setup, lang, photos, server.appData);
    await setup.close();
    for (const [name, { height, shoot }] of shots) {
      step(`  ${name}`);
      const api = await signIn(server, { locale: WORDS[lang].locale, viewport: { width: 1440, height } });
      const file = join(OUT, "docs/screenshots", lang === "zh" ? "zh" : "", `${name}.png`);
      await shoot({ ...api, lang, w: WORDS[lang], root, photos, save: async (page, options) => { await settle(page, options); await savePicture(page, file, { palette: false }); } }).catch(async (error) => {
        // Keeps what was on screen, to show where it stopped.
        for (const page of api.context.pages()) await page.screenshot({ path: join(WORK, `${lang}-${name}-failed.png`) });
        throw error;
      });
      made.push([file, 2880, height * 2]);
      await api.close();
    }
    await server.stop();
  }

  if (wanted("og")) {
    step("preview pictures");
    const folder = join(WORK, "og");
    buildOgData(join(folder, "data"));
    const server = await startServer("kago-readme-og", folder, web);
    made.push(...(await shootOg(server, OG, OUT)));
    await server.stop();
  }

  step("done");
  for (const [file, width, height] of made) {
    const size = execFileSync("magick", ["identify", "-format", "%wx%h", file]).toString();
    console.log(`${size === `${width}x${height}` ? "ok       " : "WRONG SIZE"}  ${size}  ${file}`);
    if (size !== `${width}x${height}`) process.exitCode = 1;
  }
  const missing = photos.filter((photo) => !photo.source);
  for (const photo of missing) console.log(`STAND-IN  ${photo.en}: save ${origin(photo)} as ${join(CACHE, `${photo.key}.jpg`)}`);
  if (missing.length) process.exitCode = 1;
}

try { await main(); } finally { await closeBrowser(); stopAll(); }
