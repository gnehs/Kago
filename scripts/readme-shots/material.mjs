// The demo material: photos (or stand-ins), videos, subtitles, an archive and other files.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, extname, join } from "node:path";

const sh = (cmd, args) => execFileSync(cmd, args, { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 28 });
const ffmpeg = (...args) => sh("ffmpeg", ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", ...args]);
const at = (text) => new Date(`${text}+08:00`);

/**
 * Each photo: where it comes from (an Unsplash ID or a Wikimedia Commons file), its file name in both languages, tags,
 * modification time, and the three colours of its stand-in (top of the sky, bottom of the sky, land).
 * docs/screenshots/CREDITS.md credits the same eight.
 */
export const PHOTOS = [
  { key: "arashiyama", commons: "Arashiyama Bamboo Forest, Kyoto, Japan (Unsplash).jpg", en: "Arashiyama bamboo", zh: "嵐山竹林", tags: ["blue", "yellow"], time: "2026-04-11T08:12:00", colors: ["3f6b3a", "9cc27a", "1d3320"] },
  { key: "fushimi", unsplash: "aWgpnQfvk8w", en: "Fushimi Inari torii gates", zh: "伏見稻荷 千本鳥居", tags: ["red", "blue"], time: "2026-04-10T07:24:00", colors: ["f2a25c", "e2622b", "5b2416"] },
  { key: "gion", commons: "Streets of Gion, Kyoto - Gion7708.jpg", en: "Gion at night", zh: "祇園 夜", tags: [], time: "2026-04-10T19:46:00", colors: ["16224d", "4d5a94", "20140f"] },
  { key: "kamo", unsplash: "G7VpjN5HA5U", en: "Kamo River", zh: "鴨川", tags: [], time: "2026-04-12T10:05:00", colors: ["6fb2dd", "d6ecf5", "5f8f4a"] },
  { key: "kinkakuji", commons: "500px photo (188687391).jpeg", en: "Kinkaku-ji", zh: "金閣寺", tags: ["green"], time: "2026-04-11T13:31:00", colors: ["a9cbe0", "f3e3a6", "55753f"] },
  { key: "kiyomizu", commons: "Kyoto 20180806101951 (32863033098).jpg", en: "Kiyomizu-dera", zh: "清水寺", tags: ["red"], time: "2026-04-12T11:08:00", colors: ["9fd0dc", "ffe2a8", "24496b"] },
  { key: "nishiki", commons: "Japan 2010 DSCN3407 (5372627449).jpg", en: "Nishiki Market", zh: "錦市場", tags: [], time: "2026-04-12T15:20:00", colors: ["c94f38", "f0a05a", "2b1a18"] },
  { key: "philosopher", commons: "Japan Spring Down the Philosopher's Path (14164491752).jpg", en: "Philosopher's Path", zh: "哲學之道 櫻花", tags: ["yellow"], time: "2026-04-09T11:40:00", colors: ["e9d7dc", "f6bfcd", "6b5a4c"] }
];

const PICTURE = new Set([".jpg", ".jpeg", ".png", ".webp", ".avif", ".heic"]);

/** Where the originals are kept between runs; git ignores it. */
export const CACHE = join(import.meta.dirname, "photos");

/** The largest picture in ~/Downloads whose name holds this ID. Unsplash turns scripts away, so its photos are downloaded by hand. */
function downloaded(id) {
  const folder = join(homedir(), "Downloads");
  if (!existsSync(folder)) return undefined;
  return readdirSync(folder)
    .filter((name) => name.includes(id) && PICTURE.has(extname(name).toLowerCase()))
    .map((name) => join(folder, name))
    .sort((a, b) => statSync(b).size - statSync(a).size)[0];
}

/** Fetches a Commons file at most 3840 px wide into the cache. */
function fetched(name, out) {
  const url = `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(name.replaceAll(" ", "_"))}?width=2000`;
  try {
    execFileSync("curl", ["-fsSL", "--retry", "2", "-A", "kago-readme-shots/1.0", "-o", `${out}.part`, url], { stdio: ["ignore", "ignore", "pipe"] });
    renameSync(`${out}.part`, out);
    return out;
  } catch {
    rmSync(`${out}.part`, { force: true });
    return undefined;
  }
}

function original(photo) {
  const cached = join(CACHE, `${photo.key}.jpg`);
  if (existsSync(cached)) return cached;
  if (photo.unsplash) return downloaded(photo.unsplash);
  mkdirSync(CACHE, { recursive: true });
  return fetched(photo.commons, cached);
}

/** Where to get a photo by hand. */
export const origin = (photo) => photo.unsplash ? `https://unsplash.com/photos/${photo.unsplash}` : `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(photo.commons.replaceAll(" ", "_"))}`;

function standIn(colors, out) {
  const [top, low, land] = colors.map((hex) => [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)));
  const ridge = "gt(Y,H*(0.64+0.07*sin(X/190+1)+0.025*sin(X/57)))";
  const near = "gt(Y,H*(0.82+0.04*sin(X/240+3)+0.012*sin(X/41)))";
  const plane = (i) => `if(${near},${land[i]}*0.6,if(${ridge},${land[i]},${top[i]}+(${low[i]}-${top[i]})*min(1,Y/(H*0.68))))`;
  ffmpeg("-f", "lavfi", "-i", "color=black:s=2000x1333:d=1", "-frames:v", "1", "-vf", `format=gbrp,geq=r='${plane(0)}':g='${plane(1)}':b='${plane(2)}'`, "-q:v", "3", out);
}

/** Makes the eight JPGs, 2000 px wide; `source` tells a real photo from a stand-in. */
export function preparePhotos(folder) {
  mkdirSync(folder, { recursive: true });
  return PHOTOS.map((photo) => {
    const source = original(photo);
    const file = join(folder, `${photo.key}.jpg`);
    if (source) sh("magick", [source, "-auto-orient", "-resize", "2000x", "-strip", "-sampling-factor", "4:2:0", "-quality", "82", file]);
    else standIn(photo.colors, file);
    return { ...photo, file, source: source ?? null };
  });
}

/** The Kiyomizu-dera photo panned slowly for 40 seconds as 4K HEVC, and two short clips. */
export function prepareVideos(folder, photos) {
  mkdirSync(folder, { recursive: true });
  const kiyomizu = photos.find((photo) => photo.key === "kiyomizu");
  const aurora = photos.find((photo) => photo.key === "gion");
  const silence = ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo"];
  const clip = (still, seconds, size, codec, out) => {
    const [w, h] = size;
    ffmpeg("-loop", "1", "-framerate", "24", "-i", still, ...silence, "-t", String(seconds),
      "-vf", `scale=${Math.round(w * 1.04)}:${Math.round(h * 1.04)}:force_original_aspect_ratio=increase:flags=lanczos,crop=${w}:${h}:x='(iw-ow)*(0.35+0.3*t/${seconds})':y='(ih-oh)*0.5',noise=alls=5:allf=t,format=yuv420p`,
      ...codec, "-c:a", "aac", "-b:a", "128k", "-shortest", out);
  };
  clip(kiyomizu.source ?? kiyomizu.file, 40, [3840, 2160], ["-c:v", "libx265", "-preset", "veryfast", "-b:v", "16M", "-x265-params", "log-level=error", "-tag:v", "hvc1"], join(folder, "trip.mkv"));
  const h264 = ["-c:v", "libx264", "-preset", "veryfast", "-b:v", "9M"];
  clip(aurora.file, 20, [1920, 1080], h264, join(folder, "aurora.mp4"));
  clip(photos.find((photo) => photo.key === "nishiki").file, 15, [1920, 1080], h264, join(folder, "party.mov"));
}

const assFile = (title, line, font, [titleSize, lineSize]) => `[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Line,${font},${lineSize},&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,3,1,2,60,60,90,1
Style: Title,${font},${titleSize},&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,2.5,0,8,60,60,44,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.00,0:00:20.00,Title,,0,0,0,,${title}
Dialogue: 0,0:00:02.00,0:00:12.00,Line,,0,0,0,,${line}
`;
const srtFile = (line) => `1\n00:00:02,000 --> 00:00:12,000\n${line}\n`;

export const WORDS = {
  en: {
    locale: "en-US", documents: "Documents", downloads: "Downloads", photos: "Photos", videos: "Videos",
    album: "Kyoto 2026", home: "Home videos", trip: "Kyoto Trip 2026 4K HEVC", aurora: "Iceland aurora timelapse.mp4", party: "Birthday party.mov",
    zip: "Kyoto photos backup.zip", projects: "Projects", taxes: "Taxes", plan: "NAS backup plan.md", group: "Family",
    subtitles: [["en.ass", assFile("Kiyomizu-dera, Kyoto · April 2026", "The view from Kiyomizu-dera was even more beautiful than I imagined", "Arial", [38, 64])], ["ja.srt", srtFile("清水寺の眺めは、想像以上に美しかった。")]],
    planText: "# NAS backup plan\n\n- Photos: every night\n- Videos: every Sunday\n- Documents: every night, 30 versions\n"
  },
  zh: {
    locale: "zh-TW", documents: "文件", downloads: "下載", photos: "照片", videos: "影片",
    album: "2026 京都", home: "家庭錄影", trip: "2026 京都旅行 4K HEVC", aurora: "冰島極光縮時.mp4", party: "生日派對.mov",
    zip: "京都照片備份.zip", projects: "專案", taxes: "報稅", plan: "NAS 備份計畫.md", group: "家人",
    subtitles: [["en.srt", srtFile("The view from Kiyomizu-dera was even more beautiful than I imagined")], ["zh-TW.ass", assFile("京都・清水寺　2026 年 4 月", "清水寺的景色，比想像中還要美", "Noto Sans TC", [64, 120])]],
    planText: "# NAS 備份計畫\n\n- 照片：每天晚上\n- 影片：每週日\n- 文件：每天晚上，保留 30 個版本\n"
  }
};

const put = (file, content) => { mkdirSync(dirname(file), { recursive: true }); if (content !== undefined) writeFileSync(file, content); };
const stamp = (file, time) => utimesSync(file, at(time), at(time));

/** The whole tree of demo data for one language. */
export function buildData(data, lang, photos, videos) {
  const w = WORDS[lang];
  const album = join(data, w.photos, w.album);
  mkdirSync(album, { recursive: true });
  for (const photo of photos) {
    const file = join(album, `${photo[lang]}.jpg`);
    copyFileSync(photo.file, file);
    stamp(file, photo.time);
  }
  const home = join(data, w.videos, w.home);
  mkdirSync(home, { recursive: true });
  const copies = [["trip.mkv", `${w.trip}.mkv`, "2026-04-20T21:36:00"], ["aurora.mp4", w.aurora, "2026-02-17T22:10:00"], ["party.mov", w.party, "2026-08-22T20:03:00"]];
  for (const [from, name, time] of copies) { copyFileSync(join(videos, from), join(home, name)); stamp(join(home, name), time); }
  for (const [suffix, text] of w.subtitles) { const file = join(home, `${w.trip}.${suffix}`); put(file, text); stamp(file, "2026-04-21T22:15:00"); }

  const downloads = join(data, w.downloads);
  mkdirSync(downloads, { recursive: true });
  const zip = join(downloads, w.zip);
  sh("zip", ["-q", "-0", "-j", zip, ...photos.map((photo) => join(album, `${photo[lang]}.jpg`))]);
  ffmpeg("-f", "lavfi", "-i", "anoisesrc=a=0.02:c=pink:r=44100", "-t", "1500", "-ac", "1", "-b:a", "96k", join(downloads, "podcast-ep42.mp3"));
  put(join(downloads, "readme.txt"), lang === "en" ? "Files dropped here are sorted every weekend.\n" : "放進來的檔案每個週末整理一次。\n");
  const iso = join(downloads, "ubuntu-26.04-live-server.iso");
  put(iso, "");
  truncateSync(iso, 2_847_000_000);
  for (const [name, time] of [[w.zip, "2026-10-06T22:41:00"], ["podcast-ep42.mp3", "2026-10-07T08:02:00"], ["readme.txt", "2026-03-02T10:30:00"], ["ubuntu-26.04-live-server.iso", "2026-04-24T09:18:00"]]) stamp(join(downloads, name), time);

  const documents = join(data, w.documents);
  put(join(documents, w.projects, "notes.md"), "# Notes\n");
  put(join(documents, w.taxes, "2026.txt"), "2026\n");
  put(join(documents, w.plan), w.planText);
  for (const [name, time] of [[w.projects, "2026-09-30T17:25:00"], [w.taxes, "2026-05-28T21:12:00"], [w.plan, "2026-10-05T23:04:00"]]) stamp(join(documents, name), time);
  for (const [folder, time] of [[album, "2026-04-12T21:30:00"], [home, "2026-08-22T20:05:00"]]) stamp(folder, time);
}

/** What the window in the preview picture holds, in the order shown. */
export const OG = {
  en: { home: "Home", folder: "Documents", tagline: ["A desktop-style file manager", "for your NAS"], items: ["Photos/", "Projects/", "Fushimi Inari.jpg", "Kyoto 4K.mkv", "Mixtape.flac", "Budget.xlsx", "Contract.pdf", "Backup.zip", "README.md", "Slides.pptx", "server.ts", "library.db"], readme: "# Kago\n\nA desktop in\nthe browser.\n\n- Files\n- Shares\n" },
  zh: { home: "個人", folder: "文件", tagline: ["裝在 NAS 上的", "桌面式檔案管理器"], items: ["照片/", "專案/", "伏見稻荷.jpg", "京都 4K.mkv", "精選輯.flac", "預算.xlsx", "合約.pdf", "備份.zip", "說明.md", "簡報.pptx", "server.ts", "媒體庫.db"], readme: "# Kago\n\n瀏覽器裡的\nNAS 桌面\n\n- 檔案\n- 分享\n" }
};

/** The files need only a name and an icon, so they are empty; modification times run from new to old, so sorting by them gives the order shown. */
export function buildOgData(data) {
  for (const { home, folder, items, readme } of Object.values(OG)) {
    const base = join(data, home, folder);
    mkdirSync(base, { recursive: true });
    items.forEach((name, index) => {
      const path = join(base, name.replace(/\/$/, ""));
      if (name.endsWith("/")) mkdirSync(path);
      else put(path, name.endsWith(".md") ? readme : "");
      const time = new Date(at("2026-10-08T12:00:00").getTime() - index * 3_600_000);
      utimesSync(path, time, time);
    });
  }
}
