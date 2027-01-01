// How the five screenshots are composed. Coordinates are CSS px, half the pixels of the picture.
import { layout, openDesktop, placeWindow, quickOpen, settle, topWindow } from "./page.mjs";

const label = (lang, en, zh) => (lang === "zh" ? zh : en);
const albumView = (call, root, w) => call("PUT", "/api/folder-views", { rootSlug: root.photos.slug, path: `/${w.album}`, view: { viewMode: "grid", iconSize: "medium", sortBy: "name", sortDirection: "asc" } });
const homeView = (call, root, w) => call("PUT", "/api/folder-views", { rootSlug: root.videos.slug, path: `/${w.home}`, view: { viewMode: "list" } });
const album = (root, w, rest) => ({ slug: root.photos.slug, path: `/${w.album}`, title: w.album, ...rest });
const home = (root, w, rest) => ({ slug: root.videos.slug, path: `/${w.home}`, title: w.home, ...rest });

export const SHOTS = {
  hero: {
    height: 900,
    async shoot({ context, call, root, w, lang, photos, save }) {
      await albumView(call, root, w);
      await homeView(call, root, w);
      const fushimi = photos.find((photo) => photo.key === "fushimi")[lang];
      await layout(call, [
        home(root, w, { x: 471, y: 510, width: 758, height: 369 }),
        album(root, w, { x: 120, y: 70, width: 959, height: 520, inspectorOpen: true, selected: [`/${w.album}/${fushimi}.jpg`] })
      ], { collapsed: false });
      // Only the main picture has the Shelf; it is emptied afterwards so that it covers nothing in the others.
      const shelf = (await call("GET", "/api/shelves"))[0] ?? (await call("POST", "/api/shelves", { name: "Shelf" }));
      const items = [];
      for (const key of ["kiyomizu", "kamo", "gion", "kinkakuji"]) items.push(await call("POST", `/api/shelves/${shelf.id}/items`, { rootSlug: root.photos.slug, path: `/${w.album}/${photos.find((photo) => photo.key === key)[lang]}.jpg` }));
      await save(await openDesktop(context), { mouse: [1300, 200] });
      for (const item of items) await call("DELETE", `/api/shelves/${shelf.id}/items/${item.id}`);
    }
  },
  video: {
    height: 700,
    async shoot({ context, call, root, w, lang, save }) {
      await homeView(call, root, w);
      const trip = `/${w.home}/${w.trip}.mkv`;
      await layout(call, [home(root, w, { x: 111, y: 80, width: 699, height: 399, selected: [trip] })]);
      const page = await openDesktop(context);
      await page.locator("section[data-window]").getByText(`${w.trip}.mkv`, { exact: true }).first().dblclick();
      await page.waitForSelector("video");
      await page.waitForTimeout(1200);
      const window = await placeWindow(page, { x: 478, y: 128, width: 840 });
      const video = window.locator("video");
      await page.waitForFunction(() => document.querySelector("video").readyState >= 3, null, { timeout: 60_000 });
      const box = await video.boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForFunction(() => document.querySelector("video").currentTime >= 3.2, null, { timeout: 30_000 });
      await window.hover();
      await window.getByLabel(label(lang, "Subtitles and audio", "字幕與音軌")).click();
      await page.waitForFunction(() => document.querySelector("video").currentTime >= 5.1, null, { timeout: 30_000 });
      await save(page, { mouse: [box.x + 60, box.y + 120], keepFocus: true });
    }
  },
  shares: {
    height: 800,
    async shoot({ context, call, root, w, lang, save }) {
      await layout(call, [{ slug: root.downloads.slug, path: "/", title: w.downloads, x: 116, y: 91, width: 758, height: 478 }]);
      const page = await openDesktop(context);
      await quickOpen(page, label(lang, "Shares", "分享"));
      await placeWindow(page, { x: 384, y: 250, width: 758, height: 400 });
      await save(page);
    }
  },
  permissions: {
    height: 790,
    async shoot({ context, call, root, w, lang, save }) {
      await layout(call, [{ slug: root.documents.slug, path: "/", title: w.documents, x: 121, y: 81, width: 699, height: 418 }]);
      const page = await openDesktop(context);
      await quickOpen(page, label(lang, "Permissions", "權限"));
      await placeWindow(page, { x: 311, y: 145, width: 879, height: 618 });
      const window = await topWindow(page);
      await window.getByRole("combobox").selectOption({ label: w.photos });
      await page.waitForTimeout(500);
      await save(page);
    }
  },
  dark: {
    height: 850,
    async shoot({ context, call, root, w, save }) {
      await albumView(call, root, w);
      await homeView(call, root, w);
      await call("PATCH", "/api/settings", { theme: "dark" });
      await layout(call, [home(root, w, { x: 131, y: 90, width: 760, height: 420 }), album(root, w, { x: 400, y: 410, width: 980, height: 420 })]);
      const page = await openDesktop(context);
      await settle(page);
      await page.keyboard.press("Meta+k");
      await page.waitForTimeout(600);
      await save(page, { keepFocus: true });
      await call("PATCH", "/api/settings", { theme: "light" });
    }
  }
};
