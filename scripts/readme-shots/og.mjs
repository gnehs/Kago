// The preview picture: the name and a line about it on the left, a real Kago file window on the right, at 1.25 times its size.
import { join } from "node:path";
import { layout, openDesktop, savePicture, settle } from "./page.mjs";
import { signIn } from "./sandbox.mjs";

const ZOOM = 1.25;
const TAG = { 0: ["blue", "Blue"], 5: ["green", "Green"], 6: ["red", "Red"] };

const css = `
  .kago-topbar { display: none !important; }
  :has(> section[data-window]) > :not(section[data-window]) { display: none !important; }
  /* A window this narrow folds New away; the picture shows it. */
  section[data-window] header [class*="@md:flex"] { display: flex !important; }
  section[data-window] { left: 392.8px !important; top: 54.4px !important; width: 524px !important; height: 620px !important; }
  #og { position: fixed; z-index: 9999; left: 57.6px; top: 128px; color: var(--kago-ink, #1b1d22); pointer-events: none; }
  #og img { display: block; width: 83.2px; height: 83.2px; filter: drop-shadow(0 1px 2px rgb(0 0 0 / .18)); }
  #og b { display: block; margin-top: 22px; font-size: 72px; line-height: 1.1; font-weight: 700; letter-spacing: -0.035em; }
  #og p { margin: 10px 0 0; font-size: 22.4px; line-height: 30.4px; color: var(--muted-foreground, #6b7280); white-space: pre; }
`;

export async function shootOg(server, words, out) {
  const made = [];
  for (const [lang, w] of Object.entries(words)) {
    const { context, call, close } = await signIn(server, { locale: lang === "zh" ? "zh-TW" : "en-US", viewport: { width: 1200 / ZOOM, height: 630 / ZOOM }, scale: 2 * ZOOM });
    const roots = await call("GET", "/api/roots");
    const root = (roots.roots ?? roots).find((entry) => entry.name.normalize("NFC") === w.home);
    await call("PATCH", "/api/settings", { theme: "light", locale: lang === "zh" ? "zh-TW" : "en" });
    const paths = w.items.map((name) => `/${w.folder}/${name.replace(/\/$/, "")}`);
    for (const [index, [color, name]] of Object.entries(TAG)) await call("PUT", "/api/fs/tags", { rootSlug: root.slug, path: paths[index], tags: [{ name, color }] });
    await call("PUT", "/api/folder-views", { rootSlug: root.slug, path: `/${w.folder}`, view: { viewMode: "grid", iconSize: "medium", sortBy: "mtime", sortDirection: "desc" } });
    await layout(call, [{ slug: root.slug, path: `/${w.folder}`, title: w.folder, x: 393, y: 100, width: 524, height: 400, selected: [paths[2]] }]);
    const page = await openDesktop(context);
    await page.addStyleTag({ content: css });
    await page.evaluate((lines) => {
      const box = document.body.appendChild(document.createElement("div"));
      box.id = "og";
      box.innerHTML = '<img src="/icon.svg" alt=""><b>Kago</b><p></p>';
      box.querySelector("p").textContent = lines.join("\n");
    }, w.tagline);
    await settle(page, { mouse: [20, 480] });
    const file = join(out, lang === "zh" ? "docs/og.zh.png" : "docs/og.png");
    await savePicture(page, file, { palette: true });
    made.push([file, 2400, 1260]);
    if (lang === "en") {
      const small = join(out, "apps/web/public/og.png");
      await savePicture(page, small, { palette: true, width: 1200 });
      made.push([small, 1200, 630]);
    }
    await close();
  }
  return made;
}
