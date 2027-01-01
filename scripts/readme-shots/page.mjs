// Stilling the page before a shot, and the moves that place windows.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { REPO } from "./sandbox.mjs";

const sharp = createRequire(join(REPO, "apps/server/"))("sharp");

export const TOPBAR = 44;

/** Restores a desktop with only these file windows; coordinates are those of the screenshot. */
export function layout(call, windows, shelf = { collapsed: true }) {
  const saved = windows.map((window, index) => {
    const id = `window-${index + 1}`;
    const active = index === windows.length - 1;
    const { slug, path, title, x, y, width, height, selected = [], inspectorOpen = false, sidebarOpen = false } = window;
    return { id, rootSlug: slug, logicalPath: path, title, x, y: y - TOPBAR, width, height, zIndex: index + 1, minimized: false, maximized: false, focused: active, selectedItems: selected, inspectorOpen, sidebarOpen, tabs: [{ id: `tab-${index + 1}`, rootSlug: slug, logicalPath: path }], activeTabId: `tab-${index + 1}` };
  });
  return call("PUT", "/api/workspace", { activeWindowId: saved.at(-1)?.id ?? null, windows: saved, sidebar: { collapsed: false }, inspector: {}, shelf });
}

export async function openDesktop(context) {
  const page = await context.newPage();
  page.on("pageerror", (error) => console.log("  page error:", error.message));
  await page.goto("/");
  await page.waitForSelector(".kago-topbar");
  await page.waitForTimeout(600);
  return page;
}

/** Runs an entry of Quick open. */
export async function quickOpen(page, text) {
  await page.keyboard.press("Meta+k");
  await page.waitForTimeout(250);
  await page.keyboard.type(text);
  await page.waitForTimeout(700);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(700);
}

export const topWindow = async (page) => {
  const id = await page.evaluate(() => [...document.querySelectorAll("section[data-window]:not([hidden])")].sort((a, b) => b.style.zIndex - a.style.zIndex)[0].dataset.window);
  return page.locator(`section[data-window="${id}"]`);
};

/** Drags as a person would: the title bar moves, the bottom right corner resizes. */
export async function placeWindow(page, { x, y, width, height }) {
  const window = await topWindow(page);
  const drag = async (fromX, fromY, toX, toY) => {
    await page.mouse.move(fromX, fromY);
    await page.mouse.down();
    await page.mouse.move((fromX + toX) / 2, (fromY + toY) / 2, { steps: 4 });
    await page.mouse.move(toX, toY, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(150);
  };
  const move = async (toX, toY) => {
    const box = await window.boundingBox();
    await drag(box.x + 110, box.y + 8, box.x + 110 + toX - box.x, box.y + 8 + toY - box.y);
  };
  // Moved to the top edge before resizing, or the corner of a tall window is off screen.
  await move(x, TOPBAR);
  const box = await window.boundingBox();
  await drag(box.x + box.width - 5, box.y + box.height - 5, x + width - 5, TOPBAR + (height ?? box.height) - 5);
  await move(x, y);
  const placed = await window.boundingBox();
  if (Math.abs(placed.x - x) > 1 || Math.abs(placed.y - y) > 1 || Math.abs(placed.width - width) > 1 || (height && Math.abs(placed.height - height) > 1)) throw new Error(`The window is not where it should be: ${JSON.stringify(placed)}`);
  return window;
}

/** No hover, focus ring, tooltip or spinner, and every image drawn. `mouse` is where the pointer rests. */
export async function settle(page, { mouse = [1425, 400], keepFocus = false } = {}) {
  await page.mouse.move(...mouse);
  if (!keepFocus) await page.evaluate(() => document.activeElement?.blur?.());
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() => [...document.images].every((image) => image.complete) && !document.querySelector("[aria-busy=true], [class*=spinner], [class*=animate-spin], [role=tooltip], [data-toast]"), null, { timeout: 20_000 });
  await page.waitForTimeout(900);
}

export async function savePicture(page, file, { palette, width }) {
  mkdirSync(dirname(file), { recursive: true });
  await page.screenshot({ path: file });
  if (width) execFileSync("magick", [file, "-filter", "Lanczos", "-resize", `${width}x`, file]);
  if (palette) await sharp(readFileSync(file)).png({ palette: true, quality: 100, dither: 1, effort: 10 }).toFile(file);
  else execFileSync("magick", [file, "-strip", "-alpha", "off", "-define", "png:color-type=2", "-define", "png:compression-level=9", file]);
}
