# Kago 產品需求與實作規格

## 1. 產品名稱

Kago

## 2. 產品定位

Kago 是一個以單一 Docker container 部署的多人 NAS 檔案管理器。

Kago 不是純前端工具。前端只負責顯示、互動、拖拉操作、建立任務與接收狀態更新。所有檔案操作都必須由後端 Node.js 服務與背景 worker 執行。

Kago 的使用體驗接近瀏覽器中的桌面檔案管理環境。使用者登入後會看到上次離開時的 Workspace，包括所有開啟中的檔案視窗、視窗位置、大小、分頁、路徑與中轉區；任務狀態則隨時從後端讀回來。

核心目標：

* 單一 Docker container 部署，一行 `docker run` 就能用。
* 不需要 Docker Compose 編排其他服務；想用 Compose 啟動這一個 container 也可以。
* 不使用 Next.js。
* 前端使用 React + Vite。
* 後端使用 Node.js + Fastify。
* 資料庫使用 Node.js 內建 `node:sqlite`。
* 不使用 Redis、不使用 BullMQ、不使用外部資料庫。
* 使用者只需要掛載資料夾即可使用：`/data` 底下的每個資料夾就是一個位置。
* 支援把 SMB、SFTP、WebDAV、FTP 上的資料夾加成遠端位置。
* 支援多人帳號、群組、以位置（root）為單位的權限與分享連結。
* 支援背景任務，前端關閉後任務仍繼續執行。
* 支援同一個網頁畫布中多開檔案視窗，每個視窗可以有多個分頁。
* 支援類似 Dropover 的中轉區。
* 支援在瀏覽器裡預覽與播放：圖片、影片（必要時即時轉檔）、音樂、文字、PDF、Office 文件。
* 支援高度客製化 UI，使用 Base UI、Tailwind CSS 與專案自己持有的元件。
* 支援存在檔案上的標籤，以及每個人自己的常用標籤清單。
* 介面有 English、繁體中文、简体中文、日本語。

## 3. 非目標

不做：

* Next.js
* 需要其他服務才能運作的部署：Redis、BullMQ、PostgreSQL / MySQL
* 純前端長任務
* 當 WebDAV / SMB server（Kago 只以 client 的身分連到遠端位置）
* Office 線上編輯（只有預覽）
* 全文搜尋
* 完整 macOS native helper
* 拖移到桌面原生整合
* LDAP / SAML（單一登入只有 OpenID Connect）
* OPA / Casbin
* 企業級 policy engine、路徑級 ACL（見 §33）
* 執行中任務的暫停與續傳（task resume）

最初列為非目標、後來做了的：

```txt
影片轉檔（播放時即時轉，以及把檔案轉成另一種格式）
單一登入（OIDC）
檔案標籤的讀寫
WebDAV（作為遠端位置的一種）
```

## 4. 技術棧

### Frontend

* React
* Vite
* TypeScript
* React Router
* TanStack Query
* Zustand
* Tailwind CSS
* Base UI
* lucide-react（圖示）
* 檢視器：hls.js、libass（WebAssembly）、PDF.js、CodeMirror、docx-preview、SheetJS、pptx-preview

### Backend

* Node.js 24
* TypeScript
* Fastify
* WebSocket（`@fastify/websocket`）
* `node:sqlite`
* `worker_threads`（任務與縮圖各自的 worker）
* Zod
* sharp、MuPDF、ExifTool（縮圖與影像資訊）
* rclone（遠端位置與同步）
* smbclient（SMB 位置的標籤）
* jellyfin-ffmpeg（影片轉檔、媒體資訊、縮圖）

### Container

* Single Docker image，`linux/amd64` 與 `linux/arm64`
* Single `docker run`
* Mount `/data`
* Mount `/app-data`
* 映像檔內建 rclone、smbclient 與 jellyfin-ffmpeg，不需要另外安裝

## 5. 部署方式

目標部署方式：

```bash
docker run -d \
  --name kago \
  -p 8080:8080 \
  -v /volume1/files:/data \
  -v /volume1/docker/kago:/app-data \
  -e PUID=1000 \
  -e PGID=1000 \
  --restart unless-stopped \
  ghcr.io/gnehs/kago:latest
```

`/data` 是使用者要管理的 NAS 檔案資料夾。它底下的每個資料夾各自成為一個位置；直接放在 `/data` 根目錄的檔案不會顯示。

`/app-data` 是 Kago 自己的資料目錄，所有狀態都在這裡，重建 container 不會遺失資料。

```txt
/app-data
  app.db            SQLite 資料庫
  session.secret    簽署 session 的密鑰（未提供 SESSION_SECRET 時自動產生）
  storage.key       加密遠端位置連線設定、單一登入 secret、分享連結等的金鑰
  trash/            本機位置放不了自己的 .kago-trash 時的垃圾桶
  thumbnails/
  previews/
  storyboards/      影片時間軸的預覽圖
  temp/             轉檔暫存、遠端檔案的快取
  logs/
  ssh/              Kago 自己的 SSH 金鑰，用來登入 SFTP 位置
  rclone/
  app-icons/        應用程式捷徑的圖示
  avatars/
  wallpapers/
  plugins/          另外安裝的外掛（見 §42-2）
```

container 以 root 啟動，調整好 `/app-data` 的擁有者後降權成 `PUID:PGID` 執行（沿用 linuxserver.io 的慣例）。`/data` 不會被 chown。

環境變數：

```txt
PUID / PGID                     執行 Kago 的 UID / GID，預設 1000
UMASK                           新檔案與資料夾的 umask，預設 022
PORT                            container 內監聽的 port，預設 8080
ADMIN_EMAIL / ADMIN_PASSWORD    第一次啟動時自動建立管理員，兩者必須一起提供
SESSION_SECRET                  未提供時自動產生並存進 /app-data/session.secret
TRUST_PROXY                     在反向代理後面時設定；沒有反向代理時不要設
TRANSCODE_HWACCEL               auto、nvenc、vaapi 或 none，預設 auto
TRANSCODE_VAAPI_DEVICE          VAAPI 使用的 render node
FFMPEG_PATH / FFPROBE_PATH      改用其他 ffmpeg 執行檔
TZ                              同步排程使用的時區
DATA_DIR / APP_DATA_DIR         映像檔內已設為 /data 與 /app-data
```

Kago 本身只提供 HTTP。從外網存取時放在反向代理後面並啟用 HTTPS，代理要開啟 WebSocket（`/ws`）並放寬上傳大小限制。

## 6. 高階架構

```txt
Kago container
  ├─ React + Vite static frontend
  ├─ Node.js Fastify API server
  ├─ WebSocket event server（/ws）
  ├─ Worker manager
  ├─ SQLite database via node:sqlite
  ├─ Task worker：files（worker thread）
  │   ├─ copy
  │   ├─ move
  │   ├─ compress
  │   ├─ extract
  │   └─ sync
  ├─ Task worker：removal（worker thread）
  │   ├─ delete-to-trash
  │   ├─ delete
  │   ├─ restore-trash
  │   └─ empty-trash
  ├─ Task worker：media（worker thread）
  │   ├─ convert
  │   └─ remux
  ├─ Thumbnail worker（worker thread）
  ├─ Sync scheduler
  ├─ Auto-convert watcher
  ├─ rclone daemon（遠端位置）
  ├─ ffmpeg / ffprobe（轉檔、媒體資訊）
  ├─ /data
  └─ /app-data
```

前端不是任務執行者。

前端建立任務後可以關閉。任務必須繼續在後端 worker 執行。

## 7. 專案目錄

```txt
kago/
  package.json
  pnpm-workspace.yaml
  tsconfig.base.json
  Dockerfile
  README.md / README.zh.md
  DESIGN.md
  requirements.md
  docker/
  docs/
  scripts/

  apps/
    web/
      index.html
      vite.config.ts
      src/
        main.tsx
        App.tsx
        styles.css
        api/
        components/
          ui/              基礎表單元件
          kago/            包裝 Base UI 的 Kago 元件
        features/
          workspace/
          windows/
          files/
          tasks/
          shelves/
          shares/
          permissions/
          tags/
          trash/
          sync/
          convert/
          plugins/         外掛的預覽視窗
          apps/
          auth/
          admin/
          about/
        stores/
        lib/
        locales/
        types/

    server/
      src/
        main.ts
        app.ts             建立 server、CSRF 檢查、WebSocket 與靜態檔，再註冊 http/ 的路由
        recover.ts         管理員進不來時在主機上執行的救援指令

        http/              HTTP 路由，依領域分檔（auth、admin、roots、fs、media、tasks、shares……）

        config/
          env.ts
          threadpool.ts

        db/
          db.ts            開啟資料庫與升級舊資料
          schema.sql

        services/
          auth.service.ts
          oidc.service.ts
          path.service.ts
          permission.service.ts
          root.service.ts
          storage.service.ts
          fs.service.ts
          trash.service.ts
          media.service.ts
          transcoder.ts      播放用的 HLS 轉檔
          image.service.ts
          task.service.ts    各種任務的執行方式
          task-kinds.ts      每種任務排進哪條佇列、由哪個方法執行
          task-queue.ts      tasks 表：排隊、領取、暫停、取消、清除
          task-progress.ts   執行中任務的進度與取消
          task-status.ts     任務狀態之間的轉換
          sync.service.ts
          convert.service.ts
          convert-job.service.ts
          compatibility.service.ts
          plugin.service.ts
          shelf.service.ts
          share.service.ts
          audit.service.ts
          workspace.service.ts
          preference.service.ts
          group.service.ts
          external-app.service.ts
          icon-library.service.ts
          archive-password.service.ts

        storage/           遠端位置：rclone daemon 與 client

        workers/
          worker-manager.ts
          task-worker.ts
          thumbnail-worker.ts

        ws/
          events.ts

        lib/

      test/

  packages/
    contract/              前後端共用的型別
    plugin-sdk/            外掛用的 SDK（見 §42-2）

  plugins/
    video-360/
    splat-viewer/
```

## 8. URL 路由規則

Kago 不使用 URL 表示檔案路徑。

以下 URL 不代表資料夾：

```txt
/photos
/photos/2026
/downloads
/home/documents
```

也就是說，Kago 不支援：

```txt
/:rootSlug
/:rootSlug/*
```

檔案視窗的 root、path、位置、大小、分頁都由 Workspace state 決定，不由 URL 決定。

### 保留路由

```txt
/
/login
/_kago/tasks
/_kago/shares
/_kago/trash
/_kago/settings
/_kago/account
/_kago/apps
/_kago/sync
/_kago/convert
/_kago/about
/_kago/admin/locations
/_kago/admin/users
/_kago/admin/groups
/_kago/admin/sso
/_kago/admin/permissions
/_kago/audit
/_kago/play
/s/:token
/api/*
/ws
```

主 Workspace 使用：

```txt
/
```

登入後進入 `/`，Kago 會還原使用者上次的 Workspace。

沒有整頁切換。`/_kago/*` 不是頁面：造訪它會在桌面上開啟對應的應用程式視窗，然後回到 `/`，所以它們仍然可以當作深層連結。唯一的例外是 `/_kago/play`，它在新的瀏覽器分頁裡以整頁開啟影片播放器。

`/login?local=1` 永遠顯示密碼登入表單，即使單一登入設成自動導向。

`/s/:token` 是公開分享頁，不需要登入。

## 9. Workspace 核心概念

Kago 是 browser 裡的 NAS desktop workspace。

```txt
Kago Workspace
  ├─ TopBar
  ├─ Desktop icons
  ├─ Window Manager
  ├─ File Windows
  │    ├─ Tabs
  │    ├─ Sidebar（資料夾樹）
  │    └─ Inspector
  ├─ App Windows（設定、任務、分享、垃圾桶）
  ├─ Preview Windows（影片、音樂、圖片、文件）
  ├─ Floating Shelf
  ├─ Task popover
  └─ Context Menus
```

使用者登入 Kago 後，系統必須還原該使用者上次離開時的 Workspace。

Workspace 包含：

```txt
已開啟的所有檔案視窗
每個視窗的 rootSlug
每個視窗的 logicalPath
每個視窗的位置 x/y
每個視窗的大小 width/height
每個視窗的 zIndex
每個視窗是否最大化
每個視窗是否最小化
每個視窗的分頁與目前的分頁
每個視窗的側邊欄與 Inspector 是否開著
active window
中轉區 UI 狀態
```

只有檔案視窗會存進 Workspace 並在下次登入還原；應用程式視窗與預覽視窗不會。

檢視方式與排序不屬於視窗，屬於資料夾（見 §11 的 `folder_views`）：同一個資料夾不論在哪個視窗開，都是同一個樣子。

## 10. FileWindow model

```ts
type FileWindow = {
  id: string;

  rootSlug: string;
  logicalPath: string;

  title: string;

  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;

  minimized: boolean;
  maximized: boolean;
  focused: boolean;

  selectedItems: string[];
  scrollTop?: number;

  inspectorOpen?: boolean;
  sidebarOpen?: boolean;

  tabs?: FileTab[];
  activeTabId?: string;

  createdAt: number;
  updatedAt: number;
};

type FileTab = { id: string; rootSlug: string; logicalPath: string };
```

`tabs` 是這個視窗開著的所有資料夾；`activeTabId` 指的那一個，就是 `rootSlug` 與 `logicalPath` 描述的那一個。

資料夾的樣子另外存：

```ts
type FolderView = {
  viewMode: "list" | "grid" | "columns";
  iconSize: "large" | "medium" | "small";
  sortBy: "name" | "size" | "mtime" | "type";
  sortDirection: "asc" | "desc";
};
```

範例：

```json
{
  "id": "win_1",
  "rootSlug": "photos",
  "logicalPath": "/2026/japan",
  "title": "japan",
  "x": 80,
  "y": 64,
  "width": 960,
  "height": 640,
  "zIndex": 12,
  "minimized": false,
  "maximized": false,
  "focused": true,
  "selectedItems": [],
  "inspectorOpen": false,
  "sidebarOpen": true,
  "tabs": [
    { "id": "tab_1", "rootSlug": "photos", "logicalPath": "/2026/japan" },
    { "id": "tab_2", "rootSlug": "videos", "logicalPath": "/" }
  ],
  "activeTabId": "tab_1"
}
```

## 11. Workspace state 持久化

Workspace state 必須以使用者為單位持久化。

資料表：

```sql
CREATE TABLE user_workspaces (
  user_id TEXT PRIMARY KEY,
  windows_json TEXT NOT NULL,
  active_window_id TEXT,
  sidebar_json TEXT,
  inspector_json TEXT,
  shelf_json TEXT,
  updated_at INTEGER NOT NULL
);
```

`windows_json` 存所有開啟中的 FileWindow，包含各自的分頁、側邊欄與 Inspector 是否開著。

`active_window_id` 存目前聚焦視窗。

`sidebar_json`、`inspector_json`、`shelf_json` 是工作區層級的 UI 狀態，後端不規定內容，只要求是物件：

```txt
inspector：寬度
shelf：是否收合、浮動位置
```

不屬於 Workspace、但同樣跟著帳號走的狀態另外存：

```txt
folder_views    每個資料夾的檢視方式、圖示大小、排序，可套用到子資料夾
user_settings   語言、主題等個人設定
```

所以換一個瀏覽器登入，看到的還是同一個樣子。

## 12. Workspace API

### GET /api/workspace

取得目前使用者的 workspace。

```http
GET /api/workspace
```

回傳：

```json
{
  "activeWindowId": "win_1",
  "windows": [
    {
      "id": "win_1",
      "rootSlug": "photos",
      "logicalPath": "/2026/japan",
      "title": "japan",
      "x": 80,
      "y": 64,
      "width": 960,
      "height": 640,
      "zIndex": 12,
      "minimized": false,
      "maximized": false,
      "focused": true,
      "selectedItems": [],
      "sidebarOpen": true
    }
  ],
  "sidebar": {
    "collapsed": false
  },
  "inspector": {
    "open": false,
    "width": 320
  },
  "shelf": {
    "collapsed": false
  }
}
```

還沒有存過 workspace 的使用者得到空的 `windows` 與上面這組預設值。

### PUT /api/workspace

儲存目前使用者的 workspace。

```http
PUT /api/workspace
```

後端必須驗證：

```txt
windows 必須是 array，最多 12 個
window id 不可重複
activeWindowId 必須是其中一個視窗
rootSlug 必須存在
logicalPath 必須是安全邏輯路徑
x：-200 到 10000，y：0 到 10000
width：360 到 4000，height：280 到 3000
zIndex：0 到 1000000
title 最長 160 字
每個視窗最多 12 個分頁
```

儲存時不檢查資料夾是否存在。

FileWindow render 時再處理 404 / 403。

### 資料夾的檢視方式

```txt
GET    /api/settings        個人設定，連同這個人設定過的所有資料夾檢視方式
PATCH  /api/settings
PUT    /api/folder-views
DELETE /api/folder-views
```

## 13. 啟動流程

使用者開啟 Kago：

```txt
GET /
  ↓
Fastify 回傳 React app
  ↓
GET /api/auth/setup
  ↓
還沒有任何帳號：顯示初始化頁面，建立第一位管理員
  ↓
GET /api/auth/me
  ↓
未登入：顯示登入頁（或依設定導向單一登入的提供者）
  ↓
GET /api/workspace
  ↓
還原所有 FileWindow
  ↓
每個 FileWindow 各自呼叫 /api/fs/list
```

提供了 `ADMIN_EMAIL` 與 `ADMIN_PASSWORD` 時，第一次啟動會自動建立管理員，略過初始化頁面。

如果使用者沒有 workspace：

```txt
顯示沒有視窗的桌面
桌面上有「檔案」「分享」「垃圾桶」圖示與應用程式捷徑
點「檔案」開啟第一個本機位置的 FileWindow
```

沒有 root picker。要去哪個位置，在視窗左側的資料夾樹裡選，或用快速開啟（⌘K）。

不要自動假設某個位置一定要打開。

使用者一個位置都看不到時（`/data` 底下沒有資料夾，或沒有任何權限規則），桌面上沒有「檔案」圖示，並說明原因。

## 14. Workspace 自動儲存

前端必須 debounce 儲存 workspace。

```txt
視窗開關：立即儲存
資料夾路徑改變：立即儲存
視窗移動、縮放：debounce 1000ms
active window 改變：debounce 300ms
其他改變（分頁、側邊欄、Inspector、中轉區）：debounce 700ms
```

避免每次 mousemove 都打 API。

儲存後後端會送出 `workspace.updated`，同一個帳號開著的其他分頁收到後重新讀取。

## 15. 視窗還原錯誤處理

如果 workspace 中某個 FileWindow 的 root 不存在：

```txt
該視窗顯示「找不到位置」
不要自動刪除視窗
提供 Close window
```

如果 path 不存在：

```txt
該視窗顯示「找不到資料夾」
提供「回到最上層」
提供 Close window
```

如果沒有權限：

```txt
該視窗顯示「沒有存取權」
清除 selectedItems
不要顯示舊快取資料
列出管理員的名字與 Email
提供「用 Email 請求存取」（開啟 mailto:）與 Close window
```

其他錯誤：

```txt
顯示錯誤訊息
提供 Retry 與 Close window
```

如果 root readonly：

```txt
視窗仍可顯示
所有寫入操作 disabled
```

## 16. Window Manager

Window Manager 支援：

```txt
建立新視窗
關閉視窗
聚焦視窗
拖曳移動視窗
調整視窗大小
視窗 z-index 管理
最小化（縮進頂部列上自己的那顆按鈕）
最大化
還原
雙擊標題列最大化 / 還原
限制視窗不能完全拖出畫布
視窗標題顯示目前資料夾名稱
一個視窗多個分頁
點頂部列的 Kago 顯示桌面，再點一下還原所有視窗
```

同一套 Window Manager 也管理應用程式視窗（設定、任務、分享、垃圾桶，每種只會開一個）與預覽視窗。

沒有做：

```txt
視窗吸附邊緣
左右分割
四角吸附
多視窗排列
記住每個 root 的預設視窗大小
```

視窗數量限制：

```txt
單一使用者最多 12 個開啟的檔案視窗
單一視窗最多 12 個分頁
單一視窗最小寬度 360px
單一視窗最小高度 280px
```

超過限制時，UI 顯示：

```txt
已達視窗數量上限
```

窄螢幕（寬度不到 640px）放不下並排的視窗：每個視窗都填滿桌面，不能拖動也不能縮放。這不記成最大化，同一個 workspace 回到寬螢幕還是原來的位置與大小。

## 17. 開新視窗行為

以下操作可以建立 FileWindow：

```txt
桌面的「檔案」圖示（一個檔案視窗都沒開時）
⌘ 點擊、中鍵點擊「檔案」圖示，或它右鍵選單的「在新視窗開啟」
「檔案」圖示右鍵選單裡列出的每個位置
資料夾或側邊欄項目右鍵 Open in New Window
Cmd/Ctrl + N、Alt + N
Cmd/Ctrl + Enter（選取的是資料夾時）
快速開啟（⌘K）選擇位置或最近去過的資料夾
```

以下操作在同一個視窗裡開新分頁：

```txt
標題列尾端的「＋」
Alt + T
資料夾右鍵 Open in New Tab
中鍵點擊資料夾
⌘ 點擊或中鍵點擊側邊欄的資料夾
```

預設行為：

```txt
雙擊資料夾
  => 在目前 active window 內進入資料夾

點側邊欄資料夾樹裡的資料夾
  => 把這個視窗帶到那個資料夾，可以跨位置

點桌面的「檔案」圖示
  => 如果已有檔案視窗，聚焦最前面的那一個
  => 如果沒有，建立新視窗
```

## 18. FileWindow 載入資料夾

每個視窗各自呼叫：

```http
GET /api/fs/list?rootSlug=photos&path=/2026/japan
```

API 使用 `rootSlug + logicalPath`，但這些值來自 workspace state，不來自 URL。

後端仍必須檢查：

```txt
auth
permission
root 是否存在
path sandbox
symlink
realpath 是否在 root 內
```

## 19. Frontend 狀態規則

錯誤做法：

```txt
使用 URL 當 currentPath
使用單一 global currentPath
使用單一 global selectedFiles
```

正確做法：

```txt
workspace.windows[windowId].rootSlug
workspace.windows[windowId].logicalPath
workspace.windows[windowId].selectedItems
workspace.activeWindowId
```

Zustand 負責：

```txt
workspace state
window positions
window size
active window
selected items per window
drag state
sidebar UI
inspector UI
shelf UI
```

TanStack Query 負責：

```txt
file list cache
tasks
roots
tags
shares
permissions
```

File list query key 必須包含視窗的 root 與 path：

```ts
["fs", "list", rootSlug, logicalPath]
```

## 20. 多視窗拖移

同一 workspace 內的 FileWindow 之間必須可以拖移檔案。

行為：

```txt
從 Window A 拖到 Window B
  => 建立 copy 或 move task
  => task 由後端 worker 執行
```

拖放的目的地可以是：

```txt
另一個視窗目前的資料夾
清單裡的某個資料夾
側邊欄資料夾樹裡的資料夾（可以跨位置，停留一下會自動展開）
```

放開後在放開處顯示一份選單：

```txt
複製到這裡
搬移到這裡
取消
```

預設選在複製上（不會弄丟東西的那一個）。不要自動猜使用者是要 copy 還是 move。

唯讀的位置不接受拖放。把項目拖到它原本所在的資料夾、或把資料夾拖到自己身上，不做任何事。

同樣的事也可以用剪貼簿完成：Cmd/Ctrl + C 或 X 記下選取的項目，到目的地按 Cmd/Ctrl + V 建立 copy 或 move task。

從瀏覽器外面拖進來的檔案或資料夾是上傳，不是 task。

## 21. 中轉區

中轉區類似 Dropover，是 Workspace 級別元件，不屬於單一視窗。

功能：

```txt
使用者可以把檔案拖到中轉區
中轉區只存檔案 reference
不要在加入中轉區時複製檔案
中轉區內容存 SQLite
中轉區 UI 狀態存在 workspace
中轉區支援跨視窗同步
使用者可以從中轉區建立 copy / move / compress task
中轉區 item 顯示名稱、類型、大小、來源路徑
```

行為：

```txt
從任一 FileWindow 拖到 Shelf
  => shelf 新增 reference

從 Shelf 拖到任一 FileWindow
  => 使用該 FileWindow 的 rootSlug + logicalPath 建立 task
```

權限：

```txt
加入中轉區時，至少需要 view
從中轉區建立 copy task 時，重新檢查 source view 和 destination edit
從中轉區建立 move task 時，重新檢查 source edit 和 destination edit
```

## 22. 跨瀏覽器視窗同步

如果使用者同時開了多個瀏覽器分頁或視窗：

```txt
WebSocket 是唯一的同步來源
一個分頁改了 workspace、設定、中轉區，其他分頁收到事件後重新向 API 讀取
```

不使用 BroadcastChannel。

Workspace state 的真實來源仍是後端 SQLite。

## 23. 拖移到桌面

拖移到桌面不是核心功能，沒有做。

下載：

```txt
單一檔案：GET /api/fs/download
資料夾或多個項目：GET /api/fs/download-zip，邊讀邊串流成一個 zip
```

zip 裡的檔案不壓縮（store），下載速度跟著磁碟而不是 CPU；按下下載就開始，不先在伺服器上打包，也不留暫存檔。

後續可做：

```txt
Chrome-only DownloadURL experimental support
File System Access API 寫入使用者授權資料夾
macOS helper 提供真正 Finder-like 行為
```

## 24. Root model

位置（root）有兩種：

```txt
本機位置   /data 底下的第一層資料夾。Kago 自己發現它們，管理員不需要建立
遠端位置   SMB、SFTP、WebDAV、FTP 上的資料夾，由管理員在「設定 → 位置」新增
```

`roots` 必須有 `slug` 欄位。

```sql
CREATE TABLE roots (
  id TEXT PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  base_path TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'local',
  config TEXT,
  readonly INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
```

`provider` 是 `local` 或遠端的種類。`config` 只有遠端位置有：整份連線設定以 `storage.key` 加密後存放，已存的密碼不會送回瀏覽器。遠端位置的 `base_path` 是空的。

slug 規則：

```txt
只能使用 a-z、0-9、-、_
不可為空
不可包含 /
不可使用保留字
由名稱自動產生；名稱裡沒有 ASCII 字母時（例如中文）改用穩定的雜湊（folder-48e9e532）
與既有的 slug 或保留字相同時，在後面加上 -2、-3…
建立後不會修改，改名不影響 slug、權限與分享連結
```

範例：

```txt
photos
downloads
home
movies
backup
```

管理員可以做的事：

```txt
改位置的顯示名稱
把位置設為唯讀
新增、修改、移除遠端位置（儲存前可以先測試連線）
```

移除遠端位置只移除 Kago 裡的紀錄，檔案留在原處；指向它的分享連結、權限規則、中轉區項目、喜好位置、資料夾檢視方式與垃圾桶紀錄會一併移除。

位置在介面上與在分享、權限裡不分本機與遠端，某種位置才有的東西（標籤只在本機與 SMB 位置）在其他位置不出現。

「設定 → 位置」會標出最上層資料夾就讀不到或寫不進去的本機位置，並顯示 Kago 實際使用的 UID 與 GID。

## 25. 保留 slug

以下 slug 不可作為 root slug：

```txt
api
assets
auth
login
logout
admin
settings
tasks
shares
shelves
tags
trash
users
groups
permissions
audit
s
_kago
static
favicon.ico
robots.txt
```

## 26. UI 技術與設計系統

設計上的決定記在 `DESIGN.md`；實際數值以 `apps/web/src/styles.css` 為唯一來源。這裡只列大原則。

Kago UI 使用：

```txt
React
Vite
Tailwind CSS
Base UI
TanStack Query
Zustand
```

UI 方針：

```txt
Base UI 作為低階 accessible primitives
Tailwind 作為 styling layer
基礎元件由專案自己持有與修改，不安裝現成的元件庫
不要做成一般後台模板
不要直接依賴大型預設主題
```

元件分三層：

```txt
components/ui/     Button、Input、Select、Field、Checkbox 等基礎表單元件
components/kago/   包裝 Base UI 的 Kago 元件，以及不只一個功能會用到的東西
features/          依功能分資料夾，每個畫面一個檔案
```

Base UI primitive 不應到處直接散落在 feature code 中，應包成 Kago 自己的 design system component。

例如：

```txt
KagoContextMenu
KagoDropdownMenu
KagoDialog
KagoPopover
KagoTooltip
KagoIconButton
KagoSegmented
KagoWindow
KagoStatusBar
KagoToaster
KagoEmptyState
```

規則：

```txt
只有圖示的按鈕一律用 KagoIconButton，它同時提供 tooltip 與無障礙名稱
需要使用者輸入或確認時用 Kago 自己的對話框，不用瀏覽器的 prompt() / confirm()
操作失敗一律用 toast 告知，不讓錯誤靜默消失
每個清單都要有載入中與空狀態
檔案操作只有一份選單，右鍵與工具列的「⋯」開的是同一份
```

## 27. Tailwind 設計規則

使用 Tailwind CSS 與 CSS variables 建立 design tokens。

所有顏色、圓角、密度都定義成 `--kago-*` CSS 變數，再透過 Tailwind `@theme` 對應成語意名稱：

```css
:root {
  --kago-bg: ;                 /* canvas */
  --kago-surface: ;            /* surface */
  --kago-surface-elevated: ;   /* elevated */
  --kago-border: ;             /* line */
  --kago-border-strong: ;      /* line-strong */
  --kago-text: ;               /* ink */
  --kago-text-muted: ;         /* muted */
  --kago-text-faint: ;         /* faint */
  --kago-accent: ;             /* accent */
  --kago-hover: ;              /* hover */
  --kago-danger: ;
  --kago-warning: ;
  --kago-success: ;
  --kago-folder: ;             /* 資料夾圖示、桌面上的位置 */
  --kago-kind-image: ;         /* 檔案圖示依種類上色：image、video、audio、archive、document、sheet、slides、code */
}
```

圓角：`sm` 5px、`md` 7px、`lg` 12px。列高 32px、控制項高度 30px、字級 13px，不提供密度切換。

介面由幾種「材質」做成（凸起、凹下、玻璃…），每種材質是一組背景與陰影的變數加上一個 class；元件挑一種來用，不自己寫漸層或陰影。

需求：

```txt
淺色為預設，深色跟隨系統或由使用者切換，兩種主題都必須可用
不載入網路字體，使用各平台的系統字體（libass 繪製字幕用的 Noto Sans 是唯一例外）
動畫都在 200ms 以內，尊重 prefers-reduced-motion，也可以在設定裡整個關掉
窄螢幕（寬度不到 640px）可用
```

不要把顏色寫死在大量 component 裡。

顏色要集中在 CSS variables 與 Tailwind theme。

## 28. UI 主要區塊

```txt
TopBar（唯一的常駐外框）
  - Kago（顯示桌面 / 還原所有視窗）
  - 開啟中的視窗
  - 快速開啟（⌘K）
  - 任務狀態與最近任務的面板
  - 帳號選單（帳號、設定、關於、登出）

Desktop
  - 桌面背景
  - 圖示：檔案、分享、垃圾桶
  - 應用程式捷徑（其他服務的網址）
  - FileWindow
  - App window
  - Preview window
  - Floating Shelf
  - Context Menus

FileWindow
  - Title bar（控制鈕、名稱或分頁、＋）
  - Toolbar（側邊欄開關、上一頁 / 下一頁、路徑列、篩選、檢視方式、⋯）
  - Sidebar（資料夾樹，最上層是所有位置）
  - File list / File grid / Columns
  - Context menu
  - Multi-select
  - Drag selection
  - Status bar

Inspector（每個檔案視窗各自開關）
  - 圖示、名稱、種類與大小
  - 一般（資料夾的大小在這裡：選到才算，換選別的就停）
  - 拍攝資訊 / 影片資訊
  - 標籤
  - 分享連結

App windows（每種只會開一個）
  - 任務：queued / running / paused / failed / done，進度、取消、重試、清除已完成
  - 分享：所有分享連結
  - 垃圾桶：還原、清空
  - 設定
      個人：一般、帳號、應用程式、同步
      管理：位置、使用者、群組、單一登入、權限、稽核紀錄
      Kago：關於

Preview windows
  - 影片、音樂、圖片、文字與程式碼、Markdown、PDF、Office、SQLite 資料庫
```

桌面本身沒有側欄。桌面圖示是「要去的地方」，頂部列是系統狀態。

視覺方向：

```txt
像 Finder 一樣直覺
像 NAS File Station 一樣完整
像 Dropover 一樣有中轉區
像現代設計工具一樣細緻
```

## 29. Keyboard shortcuts

```txt
Cmd/Ctrl + K、Cmd/Ctrl + P:
  快速開啟：位置、最近去過的資料夾、應用程式捷徑、Kago 的每個視窗與設定頁

Cmd/Ctrl + N:
  開新檔案視窗，預設開啟目前 active window 的 root/path

Cmd/Ctrl + W:
  關閉 active window；視窗有多個分頁時先關目前的分頁

Alt + N / Alt + W:
  同 Cmd/Ctrl + N、Cmd/Ctrl + W。一般瀏覽器分頁會攔走 Cmd/Ctrl + N 與 Cmd/Ctrl + W，
  所以這兩組才是分頁內實際可用的快捷鍵

Alt + T:
  在 active window 開新分頁

Cmd/Ctrl + L:
  聚焦 active window 的 breadcrumb / address bar

Cmd/Ctrl + R:
  refresh active window file list

Cmd/Ctrl + I:
  開關 active window 的 Inspector

Cmd/Ctrl + C / X / V:
  複製、剪下選取的項目，貼到目前的資料夾

Arrow keys:
  在 active window 中移動選取；直欄檢視與樹狀清單裡，左右是進出資料夾

Enter:
  開啟資料夾或預覽檔案

Cmd/Ctrl + Enter:
  在新視窗開啟選取的資料夾

Backspace:
  回上一層

Cmd/Ctrl + A:
  active window 全選

Esc:
  清除 active window 選取、關閉 context menu，或關閉作用中的預覽視窗
```

快捷鍵只作用於 active window。對話框與選單開著時，鍵盤屬於它們；游標在輸入框裡時，快捷鍵不作用。

## 30. 視窗層級

Window Manager 必須統一管理 z-index。

```txt
檔案視窗、應用程式視窗、預覽視窗: 100-499
Shelf: 600
任務彈出面板: 700
Context menu: 800
Dialog: 900
Toast、Tooltip: 1000
```

桌面圖示在所有視窗底下。

Context menu、Dialog、Popover 不應被 FileWindow 擋住。

## 31. 資料庫初始化

使用 Node.js 內建 `node:sqlite`。

啟動時：

```txt
確認 /data 與 /app-data 存在，建立 /app-data 底下的子目錄
初始化 SQLite
啟用 WAL
啟用 foreign_keys
設定 busy_timeout
執行 schema.sql（全部是 CREATE … IF NOT EXISTS）
升級舊資料庫：補上後來新增的欄位，轉換舊格式的資料
將上次 running task 標成 interrupted
把 /data 底下的資料夾對應成本機位置
啟動 task worker
啟動同步排程
啟動 HTTP / WebSocket server
```

沒有 migrations 目錄，也沒有版本號。升級寫在 `db/db.ts`：每一步先看資料庫現在的樣子（有沒有某個欄位）再決定要不要做，所以重複執行是安全的。task worker 會在同一時間開啟同一個資料庫，升級必須容許對方已經先做完。

初始化範例：

```ts
import { DatabaseSync } from "node:sqlite";
import path from "node:path";

const appDataDir = process.env.APP_DATA_DIR ?? "/app-data";
const dbPath = path.join(appDataDir, "app.db");

export const db = new DatabaseSync(dbPath);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
`);
```

## 32. 核心資料表

以下與 `apps/server/src/db/schema.sql` 一致，那個檔案才是唯一來源。

### users

```sql
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'USER',
  disabled INTEGER NOT NULL DEFAULT 0,
  avatar_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
```

`role`：

```txt
ADMIN   可以存取所有位置，並管理位置、使用者、群組、單一登入、權限與稽核紀錄
USER    只能進入有權限規則的位置
```

曾經有過 `GUEST` 角色，但它能做的事與 `USER` 完全相同，已經移除；升級時既有的 `GUEST` 帳號會改成 `USER`。單一登入自動建立的帳號一律是 `USER`。

`avatar_at` 是頭貼上次設定的時間，沒有頭貼時是 NULL。

### sessions

```sql
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  token_hash TEXT UNIQUE NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER,
  identity_id TEXT,
  oidc_refresh TEXT,
  oidc_checked_at INTEGER,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
```

`identity_id`、`oidc_refresh`、`oidc_checked_at` 只有透過單一登入開始的 session 才有：是哪個身分、加密過的 refresh token、上次向提供者確認的時間。

### user_identities

單一登入綁定的身分。綁定之後認人只看 `issuer + subject`。

```sql
CREATE TABLE user_identities (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  email TEXT,
  display_name TEXT,
  created_at INTEGER NOT NULL,
  last_login_at INTEGER,
  UNIQUE (issuer, subject),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX idx_user_identities_user
ON user_identities(user_id);
```

### app_settings

整個伺服器的設定（例如單一登入）。

```sql
CREATE TABLE app_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
```

### groups

```sql
CREATE TABLE groups (
  id TEXT PRIMARY KEY,
  name TEXT UNIQUE NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE group_members (
  group_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'MEMBER',
  source TEXT,
  PRIMARY KEY (group_id, user_id),
  FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
```

`group_members.source` 是 `oidc` 時，表示這個成員資格是提供者的群組帶來的，也可以被它收回；手動加入的是 NULL。

### roots

```sql
CREATE TABLE roots (
  id TEXT PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  base_path TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'local',
  config TEXT,
  readonly INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
```

見 §24。

### permission_rules

```sql
CREATE TABLE permission_rules (
  id TEXT PRIMARY KEY,
  principal_type TEXT NOT NULL,
  principal_id TEXT NOT NULL,
  root_id TEXT NOT NULL,
  level TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (principal_type, principal_id, root_id),
  FOREIGN KEY (root_id) REFERENCES roots(id) ON DELETE CASCADE
);
```

一個 principal 在一個 root 最多一條規則。規則沒有路徑：它涵蓋整個 root。

`principal_type`：

```txt
user
group
```

`level`：

```txt
view   列出、預覽、下載、分享
edit   view 的全部，加上上傳、建立資料夾、改名、搬移、刪除、標籤
```

### user_workspaces

```sql
CREATE TABLE user_workspaces (
  user_id TEXT PRIMARY KEY,
  windows_json TEXT NOT NULL,
  active_window_id TEXT,
  sidebar_json TEXT,
  inspector_json TEXT,
  shelf_json TEXT,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
```

### user_settings 與 folder_views

```sql
CREATE TABLE user_settings (
  user_id TEXT PRIMARY KEY,
  settings_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE folder_views (
  user_id TEXT NOT NULL,
  root_id TEXT NOT NULL,
  path TEXT NOT NULL,
  view_mode TEXT,
  auto_mode TEXT,
  icon_size TEXT,
  sort_by TEXT,
  sort_direction TEXT,
  recursive INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, root_id, path),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (root_id) REFERENCES roots(id) ON DELETE CASCADE
);
```

`folder_views.recursive` 為 1 時，這個資料夾的檢視方式也套用到它底下還沒有自己設定的資料夾。

### favorites

```sql
CREATE TABLE favorites (
  user_id TEXT NOT NULL,
  root_id TEXT NOT NULL,
  path TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, root_id, path),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (root_id) REFERENCES roots(id) ON DELETE CASCADE
);
```

喜好位置是每個人自己留著快速前往的資料夾：

```txt
每人最多 200 個，依加入的順序排列；同一個資料夾只會有一筆
GET /api/settings 一併回傳 favorites: [{ rootSlug, path }]
PUT /api/favorites { rootSlug, path } 加入；DELETE /api/favorites?rootSlug=&path= 移除
在 Kago 裡改名或搬移資料夾時，喜好位置跟著走（和 folder_views 一樣）；位置被移除時一併刪掉
資料夾在 Kago 之外被刪掉或改名時保留原本的路徑，點下去看到的是資料夾不存在
看不到的位置上的喜好位置不顯示
側邊欄最上方列出喜好位置，點一下前往、可以把東西拖進去；不像資料夾樹那樣展開
資料夾與側邊欄項目的右鍵選單、空白處的右鍵選單（目前的資料夾）可以加入或移除
快速開啟（Command Palette）把喜好位置列在位置之後、最近的資料夾之前
```

### tasks

```sql
CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  status TEXT NOT NULL,
  created_by TEXT NOT NULL,
  sources_json TEXT NOT NULL,
  destination TEXT,
  total_files INTEGER DEFAULT 0,
  processed_files INTEGER DEFAULT 0,
  total_bytes INTEGER DEFAULT 0,
  processed_bytes INTEGER DEFAULT 0,
  current_path TEXT,
  error_message TEXT,
  auth_snapshot_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER,
  cleared INTEGER NOT NULL DEFAULT 0,
  pace_fps REAL,
  pace_height INTEGER,
  phase TEXT,
  job_id TEXT,
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX idx_tasks_status_created
ON tasks(status, created_at);

CREATE TABLE task_reports (
  task_id TEXT PRIMARY KEY,
  summary_json TEXT NOT NULL,
  stats_json TEXT NOT NULL,
  changes_json TEXT NOT NULL,
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
);

CREATE TABLE task_failures (
  task_id TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  detail TEXT,
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
);
```

Task types（`packages/contract` 的 `TaskType`）：

```txt
copy
move
delete_to_trash
delete
restore_trash
empty_trash
compress
extract
sync
convert
remux
```

Task statuses（`TaskStatus`）：

```txt
queued
paused
running
cancelling    執行中被取消，等 worker 停下
done
failed
cancelled
interrupted
```

`cleared` 為 1 的任務已經從任務清單清掉，只因為某筆同步工作還要從它讀上次的結果才留著。

`phase` 是執行中的任務還數不出進度時在做什麼：`counting` 是正在算要做多少，這時的總數是目前找到的；`preparing` 是正在取得要處理的檔案。`pace_fps` 與 `pace_height` 是轉檔目前的速度與輸出高度。`job_id` 是這個任務屬於哪一筆同步或自動轉檔工作。

`task_reports` 是任務留下的報告：同步做了什麼，或試跑會做什麼。`task_failures` 是同步或轉檔整次失敗的原因（見 §42、§42-1）。

### shelves

```sql
CREATE TABLE shelves (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE shelf_items (
  id TEXT PRIMARY KEY,
  shelf_id TEXT NOT NULL,
  root_id TEXT NOT NULL,
  path TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  size INTEGER,
  added_at INTEGER NOT NULL,
  FOREIGN KEY (shelf_id) REFERENCES shelves(id) ON DELETE CASCADE,
  FOREIGN KEY (root_id) REFERENCES roots(id) ON DELETE CASCADE
);
```

### share_links

```sql
CREATE TABLE share_links (
  id TEXT PRIMARY KEY,
  token_hash TEXT UNIQUE NOT NULL,
  token_sealed TEXT,
  root_id TEXT NOT NULL,
  path TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'file',
  permission_json TEXT NOT NULL,
  expires_at INTEGER,
  max_downloads INTEGER,
  download_count INTEGER NOT NULL DEFAULT 0,
  password_hash TEXT,
  created_by TEXT NOT NULL,
  disabled INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (root_id) REFERENCES roots(id) ON DELETE CASCADE,
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE share_visits (
  share_id TEXT NOT NULL,
  visitor TEXT NOT NULL,
  seen_at INTEGER NOT NULL,
  PRIMARY KEY (share_id, visitor),
  FOREIGN KEY (share_id) REFERENCES share_links(id) ON DELETE CASCADE
);
```

`permission_json` 存分享模式。`kind` 是建立時分享的是 `file` 還是 `folder`，之後不再重新判斷；每次有人使用連結時，那個路徑必須仍是同一種東西。升級前的連結由模式補上：`upload_only` 是資料夾，其餘是檔案（當時伺服器只收這兩種組合）。`token_sealed` 是以 storage.key 加密的 token，升級前建立的連結沒有。`share_visits` 記錄哪些訪客已經算過一次（見 §39）。

### trash_items

```sql
CREATE TABLE trash_items (
  id TEXT PRIMARY KEY,
  original_root_id TEXT NOT NULL,
  original_path TEXT NOT NULL,
  trash_path TEXT NOT NULL,
  deleted_by TEXT NOT NULL,
  deleted_at INTEGER NOT NULL,
  restored_at INTEGER,
  kind TEXT,
  size INTEGER,
  item_count INTEGER,
  deletion_id TEXT,
  FOREIGN KEY (original_root_id) REFERENCES roots(id) ON DELETE CASCADE
);
```

### audit_logs

```sql
CREATE TABLE audit_logs (
  id TEXT PRIMARY KEY,
  actor_type TEXT NOT NULL,
  actor_id TEXT,
  action TEXT NOT NULL,
  root_id TEXT,
  path TEXT,
  target_json TEXT,
  result TEXT NOT NULL,
  ip TEXT,
  user_agent TEXT,
  created_at INTEGER NOT NULL,
  category TEXT,
  signal TEXT NOT NULL DEFAULT 'normal',
  subject TEXT,
  run_id TEXT,
  run_count INTEGER NOT NULL DEFAULT 1,
  run_first_at INTEGER,
  run_folders TEXT,
  head INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX idx_audit_logs_created_at ON audit_logs(created_at);
```

`category`、`signal` 在寫入時依動作寫上（見「45. Audit log」），`subject` 是 `target_json` 裡所有字串串起來，給搜尋用。`run_id`、`run_count`、`run_first_at`、`run_folders`、`head` 是連發（burst）：只有 `head = 1` 的那一列會被列出。列表用的索引都只建在 `head = 1` 的列上（依時間、依分類、依動作、依人、只看重要的、只看失敗與拒絕），另有 `run_id` 索引用來取一組連發的全部成員。

### sync_jobs

```sql
CREATE TABLE sync_jobs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  source_json TEXT NOT NULL,
  destination_json TEXT NOT NULL,
  options_json TEXT NOT NULL DEFAULT '{}',
  schedule_json TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  next_run_at INTEGER,
  last_run_at INTEGER,
  last_task_id TEXT,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE sync_runs (
  task_id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  status TEXT NOT NULL,
  error_message TEXT,
  dry_run INTEGER NOT NULL DEFAULT 0,
  scheduled INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  summary_json TEXT,
  began_at INTEGER,
  error_code TEXT,
  error_detail TEXT,
  FOREIGN KEY (job_id) REFERENCES sync_jobs(id) ON DELETE CASCADE
);

CREATE INDEX idx_sync_runs_job_started
ON sync_runs(job_id, started_at);
```

見 §42。`sync_runs` 是每筆同步工作較早的執行結果，在它們的 task 被清掉之後仍然留著。

### convert_jobs

```sql
CREATE TABLE convert_jobs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  input_json TEXT NOT NULL,
  destination_json TEXT NOT NULL,
  spec_json TEXT NOT NULL,
  options_json TEXT NOT NULL DEFAULT '{}',
  watch INTEGER NOT NULL DEFAULT 1,
  last_run_at INTEGER,
  last_task_id TEXT,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE convert_runs (
  task_id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  status TEXT NOT NULL,
  error_message TEXT,
  scheduled INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  converted INTEGER NOT NULL DEFAULT 0,
  copied INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  began_at INTEGER,
  error_code TEXT,
  error_detail TEXT,
  FOREIGN KEY (job_id) REFERENCES convert_jobs(id) ON DELETE CASCADE
);

CREATE TABLE convert_run_files (
  task_id TEXT NOT NULL,
  path TEXT NOT NULL,
  status TEXT NOT NULL,
  size_in INTEGER NOT NULL,
  size_out INTEGER,
  error_code TEXT,
  error_detail TEXT,
  skip_reason TEXT,
  FOREIGN KEY (task_id) REFERENCES convert_runs(task_id) ON DELETE CASCADE
);
```

見 §42-1。`convert_runs` 是每筆自動轉檔較早的執行結果，在它們的 task 被清掉之後仍然留著；`convert_run_files` 是每次執行裡每個檔案的結果。哪些檔案已經轉過不另外記，看目的地有沒有它（見 §42-1）。

### external_apps

桌面上的應用程式捷徑。`owner_id` 是 NULL 的捷徑由管理員放到所有人的桌面上。

```sql
CREATE TABLE external_apps (
  id TEXT PRIMARY KEY,
  owner_id TEXT,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  icon_type TEXT,
  icon_version INTEGER,
  embed INTEGER NOT NULL DEFAULT 0,
  auth_user TEXT,
  auth_secret TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX idx_external_apps_owner
ON external_apps(owner_id, created_at);

CREATE TABLE external_app_positions (
  user_id TEXT NOT NULL,
  app_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  PRIMARY KEY (user_id, app_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (app_id) REFERENCES external_apps(id) ON DELETE CASCADE
);
```

### archive_passwords

每個人存起來、解壓縮時會先試的密碼，加密存放。

```sql
CREATE TABLE archive_passwords (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  sealed TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX idx_archive_passwords_user
ON archive_passwords(user_id, created_at);
```

## 33. 權限模型

Kago 使用 app-level 權限，不依賴 Linux user 權限作為產品權限系統。

底層 Docker user 只是最後防線。實際產品權限由 Kago 的 users、groups、roots、permission_rules 決定。

### 權限以位置為單位

一條規則給一個 user 或 group 在一個 root 的 `view` 或 `edit`，root 裡的所有東西一體適用。

```txt
沒有只給某個子資料夾的規則
沒有把某個子資料夾排除在外的規則
沒有 deny
```

Kago 是家庭與小型辦公室的檔案管理器，不是企業級 ACL。規則不跟著路徑，搬移、改名、複製、壓縮就不必推算誰在半路上看得到什麼，管理員也一眼看得出誰能進哪裡。

代價：

```txt
不想讓同一批人看到的東西，必須放在另一個 root
同一批檔案不能同時從另一個已授權的 root 進得去
只想給外人一個檔案時，使用公開分享連結
```

### 權限判斷函式

必須實作：

```ts
can(actor, level, root): {
  allowed: boolean;
  reason?: string;
}
```

規則：

```txt
1. disabled user 永遠拒絕
2. root readonly 時，edit 永遠拒絕，ADMIN 也一樣
3. ADMIN 其餘一律允許
4. user 自己的規則與所屬 group 的規則相加，取最高的 level
5. edit 包含 view
6. 沒有規則就拒絕，連這個 root 都看不到
```

`require(actor, level, root, path)` 是會丟出 403 的版本。`path` 只用來寫進 audit log，不影響判斷結果。

所有 API 必須呼叫 `can()` 或 `require()`。

所有 worker 在真正執行 task 前，也必須重新檢查。

不能只在建立 task 時檢查一次，因為 task 排隊期間權限可能被移除。

### 從路徑級規則升級

舊版的規則帶有 `path_prefix` 與 `recursive`。升級時：

```txt
path_prefix 不是 / 的規則：移除
recursive = 0 的規則：移除
每移除一條，寫一筆 actor 為 system 的 permission_change audit log
同一個 principal 在同一個 root 剩下多條時，留下 level 最高的那條
```

被移除的規則不得放大成整個 root 的權限。

## 34. 檔案操作權限對照

```txt
list folder:
  view

preview file:
  view

download file / download zip:
  view

upload file:
  edit

create folder:
  edit

rename:
  edit

copy:
  source: view
  destination: edit

move:
  source: edit
  destination: edit

delete to trash / restore:
  edit

create share:
  view_only / download: view
  upload_only: edit

read tags:
  view

edit tags:
  edit

edit permissions:
  ADMIN only

compress:
  source: view
  destination: edit

extract:
  archive: view
  destination: edit

sync:
  source: view
  destination: edit
```

## 35. 路徑安全

所有前端傳來的 path 都只能是邏輯路徑，不可以直接傳實體路徑。

前端傳：

```txt
rootSlug: photos
path: /Japan/2026/a.jpg
```

後端轉換成：

```txt
/data/photos/Japan/2026/a.jpg
```

必須實作：

```ts
resolveSafePath(rootIdOrSlug, userPath)
```

需求：

```txt
normalize path
禁止 ..
禁止 null byte
禁止直接傳 /data/...
使用 realpath
確認 real path 仍在 root base path 裡
symlink 預設不允許
如果未來允許 symlink，realpath 後仍必須在 root 裡
錯誤訊息不可暴露 host 實體路徑
```

## 36. 背景任務

所有長時間任務都必須背景執行。

包含：

```txt
copy
move
delete to trash
delete
restore trash
empty trash
compress
extract
sync
convert
remux
```

前端送出：

```http
POST /api/tasks
```

`sync` 不從這裡建立，由同步工作建立（見 §42）。`convert` 與 `remux` 也不從這裡建立，各有自己的端點（見 §42-1）。

後端只建立任務，不等待任務完成。

task 建立後立即寫入 SQLite。

worker loop 從 SQLite queue claim task。

claim task 必須使用 transaction，避免多個 worker 拿到同一個任務。

概念 SQL：

```sql
BEGIN IMMEDIATE;

SELECT id
FROM tasks
WHERE status = 'queued'
ORDER BY created_at ASC
LIMIT 1;

UPDATE tasks
SET status = 'running',
    started_at = unixepoch(),
    updated_at = unixepoch()
WHERE id = ?
  AND status = 'queued';

COMMIT;
```

進度欄位：

```txt
total_files
processed_files
total_bytes
processed_bytes
current_path
phase
```

不要只存 percentage。

進度更新必須節流，避免 SQLite 寫入過度頻繁。

使用者可以對自己的任務做的事：

```txt
cancel    取消 queued、paused 或 running 的任務；running 的先變成 cancelling，worker 停下後才是 cancelled；取消中的複製會把沒寫完的目的地一起清掉
pause     只有 queued 的任務可以暫停
resume    把 paused 的任務放回佇列
retry     failed、cancelled、interrupted 的任務可以重試，重試是一個新的任務
clear     把已經結束的任務從清單清掉
```

執行中的任務不能暫停，也不支援續傳。

container 啟動時，所有 `running` task 必須標成 `interrupted`。

**重啟不留下看似完整的半成品。** 本機位置上，複製、跨磁碟的搬移與還原、壓縮、解壓縮出來的每個檔案都先寫到目標旁邊的隱藏名稱 `.kago-copy-*`，上傳是 `.kago-upload-*`，全部寫完才改名到定位（`lib/partials.ts`）。資料夾是整個寫完才出現。隱藏名稱帶著這次啟動的代號，不是這次的就是先前留下的：啟動時會清掉被中斷任務的目的地與垃圾桶裡的，其餘在下次寫入同一個資料夾時清掉。解壓縮到一半中斷時，已經解出來的檔案會留著，每個都是完整的。遠端位置由 rclone 傳送，中斷的資料夾會留下已經傳完的檔案。

收到 `SIGTERM` 或 `SIGINT` 時（`main.ts`）：進行中的請求最多再等 3 秒，執行中的任務標成 `interrupted` 並清掉半成品，最多 5 秒，9 秒時無論如何都結束，因為 Docker 等 10 秒就會強制終止。

任務只屬於建立它的人；ADMIN 看得到所有人的。

壓縮可以選壓縮密度（store、fast、normal、best）與密碼（AES-256 或 ZipCrypto）。解壓縮加密的 zip 時，先試這個人在設定裡存的密碼（`archive_passwords`，加密存放），都打不開才問。

需要留下結果的任務（同步、試跑）把報告存進 `task_reports`。

## 37. Worker 行為

任務排成三條佇列，各由一個 task worker（worker thread）執行，一次一個：`media` 是 `convert` 與 `remux`，`removal` 是丟進垃圾桶、永久刪除、還原與清空垃圾桶，`files` 是其餘所有任務。轉檔動輒幾個小時，複製大量檔案也可能要幾十分鐘，分開排才不會擋住幾秒就能做完的刪除。佇列之間仍維持使用者下指令的先後：`files` 與 `removal` 的任務若和更早排入、尚未結束的任務碰到同一個路徑（或其上層、下層），就等它結束才開始，所以「複製完再刪掉來源」不會變成邊複製邊刪；互不相干的路徑則立刻開始。

所有檔案操作（包含 worker thread 裡的）共用同一個 libuv 執行緒池，預設只有 4 條，而一個複製任務就同時佔用 8 個檔案操作，會讓開資料夾的請求排不到執行緒。`config/threadpool.ts` 在啟動的第一行把池開到 32，三條佇列全速運作時仍留有餘裕給 HTTP 請求。磁碟本身一次只能回答一件事，傳統硬碟每件事還要等磁頭移過去。所以走訪整棵樹的工作（複製、計算大小、刪除，都在 `lib/tree-ops.ts`）在每個檔案之間、大檔案的每一塊之間會先看有沒有人正在等：`app.ts` 把開資料夾、搜尋、縮圖、重新命名這類「使用者正盯著畫面等」的請求數記在主執行緒與 worker 共用的記憶體裡（`lib/give-way.ts`），數字不是零時走訪就暫停送出新的磁碟操作，請求答完才繼續，最多等 2 秒就先做一件，免得請求不斷時任務完全停住。已經送出的操作收不回來，所以請求仍要等它們做完。

因此走訪在傳統硬碟上一次只送 2 個操作，其他地方是 8 個：單一磁頭同時被問更多也不會更快，只會讓後來的請求等更久。`lib/disk-kind.ts` 從路徑的裝置編號查 Linux 的 `/sys/dev/block/<major>:<minor>/queue/rotational`（分割區往上找所屬的磁碟）來判斷，來源或目的地任一邊是就算。查不到的一律當作不是：非 Linux、網路掛載，以及 mergerfs、ZFS 這類不對應單一區塊裝置的檔案系統。由傳統硬碟組成的陣列（md、LVM）會被判定為傳統硬碟。

`scripts/bench-load-hdd.sh` 在模擬的硬碟上量測這些事：`scripts/bench-disk.mjs` 是一個 NBD 伺服器，一次只服務一個請求，位置不相鄰就要付一次尋軌時間。縮圖另外有自己的 worker。都不佔用處理 HTTP 的主執行緒。

worker 執行前必須：

```txt
讀取 task
重新 resolve safe path
重新檢查權限
檢查 root readonly
寫 audit log
開始執行
定期更新進度
送出 WebSocket event
```

worker crash 時：

```txt
不可讓整個 server crash
task 標成 failed 或 interrupted
寫 audit log
worker manager 可重啟 worker，但要有 backoff，避免無限重啟
```

碰到遠端位置的搬移、複製與同步交給 rclone 執行，worker 負責權限檢查、進度與取消。

很多遠端（SMB、OneDrive、多數 NAS 的 WebDAV）不分名稱的大小寫，列表裡的 `report.txt` 就是 `Report.txt` 的位置，而 rclone 寫入時會直接蓋過去。所以列表裡有只差大小寫的項目時，會拿新名稱去問那個位置本身（`StorageService.occupant`），找得到就算同名：複製與搬移先詢問，上傳與新增拒絕。合併資料夾時裡面的檔案也一樣。真的分大小寫的位置，兩個名稱照樣並存。每一批開始搬之前會再確認一次名稱還空著，取消時才能放心移除半成品。

磁碟拒絕存取時（`EACCES`、`EPERM`、`EROFS`），任務回報的是「執行 Kago 的系統帳號沒有這個權限」，而不是未預期的錯誤；被拒絕的路徑與 UID、GID 只寫進 log。

## 38. WebSocket

只使用 WebSocket（`/ws`），不使用 SSE。

前端開啟時要做的事：

```txt
GET /api/auth/setup
GET /api/auth/me
GET /api/workspace
GET /api/settings
GET /api/tasks
GET /api/shelves
connect WebSocket
還原 Workspace
每個 FileWindow 自己 fetch file list
```

事件格式：

```ts
type ServerEvent =
  | { type: "task.created"; userId: string; task: FileTask }
  | { type: "task.progress"; userId: string; taskId: string; patch: Partial<FileTask> }
  | { type: "task.done"; userId: string; taskId: string }
  | { type: "task.failed"; userId: string; taskId: string; error: string }
  | { type: "shelf.updated"; userId: string; shelfId: string }
  | { type: "workspace.updated"; userId: string }
  | { type: "settings.updated"; userId: string }
  | { type: "account.updated"; userId: string }
  | { type: "permission.updated"; userId?: string }
  | { type: "roots.updated" }
  | { type: "apps.updated"; userId?: string }
  | { type: "share.updated"; userId: string }
  | { type: "trash.updated"; userId: string };
```

帶著 `userId` 的事件只送給那個人（以及 ADMIN，如果那是 ADMIN 看得到的東西）；別人的事件不會送到你的連線上。

連線必須：

```txt
檢查 Origin
帶著有效的 session
在 session 失效時中斷：登出、改密碼、帳號被停用
在角色改變時重新判斷能收到什麼
```

WebSocket 只是通知，不是狀態來源。

狀態來源永遠是 SQLite / API。

前端重連後必須重新 fetch tasks，避免漏事件。

## 39. 分享功能

### 內部分享

沒有針對單一檔案或資料夾的內部分享。

要讓 user 或 group 看到東西，就給他們那個 root 的 permission rule；只想給出一個檔案時，使用公開分享連結。

### 公開分享連結

公開分享連結使用高熵 token。

DB 不存明文 token：用來查連結的是 token hash，另外存一份以 storage.key 加密的 token，讓建立者（與管理員）隨時能再複製連結。開連結時只比對 hash，不解密。升級前建立的連結沒有加密的 token，要換新的 token 才能再複製；換新 token 後舊連結立刻失效。

可設定：

```txt
到期時間
密碼
最大下載次數
是否停用
分享模式
```

三種分享模式：

```txt
view_only     只能在瀏覽器裡看，不提供下載
download      可以下載
upload_only   讓別人上傳檔案
```

```txt
view_only 與 download 可以分享檔案或資料夾
upload_only 只能分享資料夾
```

分享資料夾（`view_only` 或 `download`）時，對方看到的是那個資料夾：

```txt
列出資料夾裡的檔案與子資料夾，可以進入子資料夾（分頁，排序和檔案瀏覽器一樣：資料夾在前，再依名稱、大小、修改時間或種類）
download：任何檔案都能下載與預覽，整個資料夾或其中一個子資料夾可以打包成一個 zip 下載
view_only：每個檔案適用和分享單一檔案時同樣的規則，只有瀏覽器本身能顯示的類型可以預覽與有縮圖；不能下載，也不能打包
```

對方給的路徑一律是分享的資料夾底下的路徑：

```txt
以 / 開頭也是從分享的資料夾算起
經過和其他路徑一樣的 resolveSafePath：禁止 ..、反斜線、null byte，symlink 不允許，NFC 與 NFD 視為同一個名稱
檔案瀏覽器的清單不列出的名稱（系統檔、Kago 自己的檔案、垃圾桶）對訪客不存在，路徑也到不了
只由點與空白組成的名稱（...、.. ）一律拒絕，有些磁碟會把它們讀成上一層
被拒絕的路徑一律回答找不到，不透露那裡有什麼
回應裡只有分享的資料夾自己的名稱與它底下的路徑，不寫它在位置裡的哪裡、上一層叫什麼
```

訪客的 zip 在送出第一個 byte 之前先整個走過一次，超過上限就直接拒絕，不會送到一半斷掉：

```txt
最多 20000 個項目、32 GB
檔案原樣存入，不壓縮（分享的多半是照片與影片，壓縮不了，只會佔掉伺服器的 CPU）
同一條連結同時最多 2 個、所有連結合計同時最多 4 個 zip
```

位置是遠端（rclone）時，資料夾分享的清單、下載、預覽、縮圖與 zip 都能用；遠端的資料夾是一次讀完整棵樹才知道有多少項目，所以上限是在讀完之後才判斷。

`upload_only` 適合做收件箱：

```txt
外部使用者只能上傳
不能列資料夾
不能下載既有檔案
不能刪除
不能重新命名
```

建立分享需要的權限：`view_only` 與 `download` 要位置的 `view`，`upload_only` 要 `edit`。

分享連結給出去的東西不會超過建立者現在能做的：

```txt
每次有人使用連結時，重新檢查建立者的權限
建立者失去那個位置的權限，連結就失效
建立者被停用，連結就失效
重新啟用一條停用的連結時也要重新檢查
```

最大下載次數算的是訪客而不是請求：同一個位址與瀏覽器在 12 小時內檢視與下載同一個檔案，只算一次（`share_visits`）。分享資料夾時，訪客第一次被送出資料夾裡的任何東西（清單、檔案、預覽、縮圖或 zip）就算一次，之後 12 小時內在資料夾裡做什麼都不再算。

稽核紀錄寫下訪客下載的每個檔案（`download_via_share`，路徑是那個檔案）與每個 zip（`download_zip_via_share`，路徑是打包的資料夾，附帶檔案數與大小）；清單、預覽與縮圖不寫。

連結的密碼猜錯太多次要等（見 §44）。

公開分享連結不得支援：

```txt
delete
rename
move
extract
sync
edit permissions
```

## 40. Trash

刪除預設必須進垃圾桶，不直接永久刪除。

每個位置的垃圾桶都在它自己裡面，丟進去是同一顆磁碟上的 rename，不必複製：

```txt
本機位置   該位置頂層的 .kago-trash 資料夾（/data/<位置>/.kago-trash）
遠端位置   該位置裡的 .kago-trash 資料夾
```

`.kago-trash` 不會被列出來，不能用路徑存取，也不參與同步。

本機位置的頂層放不了 `.kago-trash`（例如不可寫）時，退回 `/app-data/trash/`；舊版丟進 `/app-data/trash/` 的項目仍可還原與清空。

丟進垃圾桶仍得跨磁碟複製（垃圾桶和檔案不在同一個檔案系統）且超過 1 GB 時，先問使用者要照樣移到垃圾桶，還是直接刪除（`delete` 任務，不可復原）。

刪除時要記錄 trash_items，連同當時就知道的：種類（檔案或資料夾）、大小（資料夾是裡面所有檔案加起來）、資料夾裡有幾個項目，以及是哪一次刪除（那個 `delete_to_trash` task 的 id；同一次丟進去的項目共用，清單依此分組、可以一起還原）。資料夾的大小與項目數不在丟進去時算：本機同一顆磁碟上的資料夾照舊只是一次 rename，task 不進計數階段、也不走過裡面的內容，所以不論多大都馬上完成，資料夾立刻離開檔案清單；那一列先以 kind 為資料夾、size 與 item_count 為空記下，丟進去之後由伺服器在 task 之外走過垃圾桶裡的那個資料夾，再把大小與項目數補上（`UPDATE` 只在那一列仍在垃圾桶、尚未還原、尚未補過時才寫；量到一半被還原或永久刪除、或資料夾在走的途中不見了，就不寫，留空）。一個 worker 同一時間只量一個資料夾，一次丟很多個也是排隊一個個量；補上後以 `trash.updated` 事件通知丟它的人（ADMIN 也會收到；網頁只重新取垃圾桶的清單），垃圾桶視窗因此重新取清單，不必重新打開。補完之前或補不出來（資料夾裡有讀不到的部分照舊算作沒有；伺服器中途停止則整個沒補）的資料夾，size 與 item_count 維持空，清單當作大小不明；worker 啟動時會把最近 200 個這樣的本機資料夾再排進同一個佇列補一次。需要複製到另一顆磁碟的資料夾，仍在 task 的計數階段走過一遍（要複製、要顯示進度），一開始就記下大小；檔案只要一次 stat，一開始就記；遠端位置的資料夾不走，大小留空。這些欄位在升級前丟進垃圾桶的項目是空的，清單把它們當作大小不明、各自單獨一項。

必須支援 restore。還原與丟進垃圾桶一樣，需要那個位置的 `edit`。

清空垃圾桶是永久刪除：

```txt
一般使用者只清掉自己丟的
ADMIN 清掉所有人的
```

清空只刪除 Kago 自己的垃圾桶裡的東西，`trash_items` 記著的路徑不在那裡面就不碰。

只永久刪除其中幾項，是 `empty_trash` task 的 `sources` 只列那幾項（`{ rootSlug: "trash", path: <trash item id> }`），權限同清空：不是自己丟的（ADMIN 除外）就略過。只有一項時，稽核紀錄的 `trash_empty` 會記下它的位置與路徑。

`GET /api/trash` 給每一項送出 kind、size、item_count、deletion_id，以及丟掉它的人（`deleter`）。一般使用者只看得到自己丟的，ADMIN 看得到所有人的。還原一次可以列好幾項（`restore_trash` 的 `sources`）：有一項的檔案已不在垃圾桶裡，整批在動任何東西之前就失敗；其餘的失敗則停在那一項，之前的已經還原，它和之後的仍在垃圾桶裡。原位置的名稱已被占用時，以「名稱 2」還原。

## 41. Tags

標籤只有一種：存在檔案上的，有名稱與七種顏色之一（或沒有顏色）。

```txt
本機位置與 SMB 位置有
本機：以平台自己的工具讀寫檔案的 extended attribute（com.apple.metadata:_kMDItemUserTags）
SMB：以 smbclient 讀寫檔案的具名串流，伺服器怎麼存由它自己決定
隨檔案清單一起讀出來
寫入：PUT /api/fs/tags，需要 edit
```

### 標籤的形狀

```txt
標籤的記號有顏色也有形狀，不靠顏色也分得出來
每種顏色有固定的形狀：紅 三角形、橙 菱形、黃 星形、綠 方形、藍 圓形、紫 五角形、灰 六角形
最容易互相看錯的顏色（紅橙黃綠之間、藍與紫）形狀差得最多
個人標籤清單裡的標籤可以另外指定形狀（圓形、三角形、菱形、方形、五角形、六角形、星形）
顯示時以名稱比對：檔案上的標籤和清單裡的同名，就用清單指定的形狀，否則用顏色的形狀
形狀只存在個人設定裡，不寫進檔案：檔案上的格式只有名稱與顏色，其他讀這個格式的系統不受影響
所以每個人看到的形狀是自己的設定；沒有顏色又沒指定形狀的標籤是一個凹孔
檔案清單裡的記號並排、不重疊
```

### 個人標籤清單

```txt
每個人一份，存在個人設定裡（settings.tags），最多 100 個，名稱不重複
每一筆只有名稱、顏色與形狀（可省略），不記是誰建的、從哪裡來的
只在「設定 → 一般」由本人新增與移除
不從檔案掃描或匯入；替檔案加標籤不會改到清單
Inspector 把清單裡這個檔案還沒有的標籤列出來，點一下就加上；這是替檔案加標籤唯一的方式，Inspector 裡不能輸入名稱或選顏色
檔案上已有、但不在清單裡的標籤照樣顯示，也可以移除
清單是空的時候，Inspector 提示先到設定建立標籤
沒有依標籤列出檔案的地方，側邊欄也沒有標籤；標籤只在看到檔案時顯示
```

如果讀寫失敗（磁碟不支援、工具不存在、伺服器沒有回應），不可以讓檔案管理功能失效：那只代表沒有標籤。

本機位置在 Linux 上依 Samba 留下的屬性判斷標籤該寫成哪個名稱：先看檔案自己，沒有線索就看同一層的其他項目，再逐層往上看到位置的根目錄。

寫入時一併更新 Finder info 裡的顏色標記（最後一個有顏色的標籤），否則 Mac 會把留下來的顏色當成標籤顯示。

SMB 位置的串流名稱裡，屬性名稱的冒號以 U+F022 傳送；smbclient 刪不掉串流，移除全部標籤時寫入空的串流。名稱含有 rclone 會改寫的字元（" * : < > ? | \，或以空白、句點結尾）的項目不讀寫標籤。

其他種類的遠端位置不出現標籤，而不是顯示成停用。

## 42. 同步

Kago 不提供 rsync。早期版本有 `rsync_pull` / `rsync_push` 兩種 task，同步也能以 rsync + SSH 連到另一台機器，這些都已經移除：SFTP 遠端位置透過 rclone 做得到同樣的事，而 rsync 是用伺服器唯一的那把 SSH 金鑰登入，等於讓能用它的人碰得到那把金鑰打得開的所有地方。映像檔不再安裝 rsync 與 openssh-client。升級時，有一端是 rsync 的同步工作、它們的執行紀錄與 task 會在伺服器啟動時刪除。

取而代之的是「同步」：把一個位置裡的資料夾帶到另一個位置裡的資料夾。

### 兩端都是位置

```txt
同步的兩端只能是 root 裡的資料夾，本機或遠端皆可
要與另一台機器同步，先把它加成遠端位置（SMB、SFTP、WebDAV、FTP）
同步本身不接受主機、帳號或密碼
```

```json
{ "kind": "location", "rootSlug": "photos", "path": "/2026" }
```

連線資訊屬於遠端位置，不屬於同步。整份連線設定加密後存進 `roots.config`，密碼不會送回瀏覽器。SFTP 也可以用 Kago 自己的 SSH 金鑰（`/app-data/ssh/id_ed25519`，第一次用到時產生），公鑰只有 ADMIN 讀得到。

### 同步工作

一筆同步工作是「從哪裡、到哪裡、做什麼、何時」：

```json
{
  "name": "照片備份",
  "source": { "kind": "location", "rootSlug": "photos", "path": "/" },
  "destination": { "kind": "location", "rootSlug": "backup", "path": "/photos" },
  "options": { "mode": "copy", "dryRun": false },
  "schedule": { "kind": "daily", "time": "03:00" },
  "enabled": true
}
```

`options.mode`：

```txt
copy     複製新增與變更過的檔案，不刪除目的地的任何東西
mirror   讓目的地與來源完全一致，會刪除來源已經沒有的項目
```

來源最上層什麼都沒有（只剩系統檔案與 `.kago-*` 也算），而目的地有東西時，`mirror` 不執行，以 `source_empty` 失敗：空的來源多半是磁碟沒有掛載，照做會把備份永久刪光。試跑也一樣。

`options.dryRun` 為 true 時是試跑：不變更任何東西，只留下一份「會變更什麼」的報告。

`schedule`：

```txt
null                               只手動執行
{ kind: "interval", minutes }      每隔一段時間，5 分鐘到 30 天
{ kind: "daily", time }            每天，HH:MM
{ kind: "weekly", weekday, time }  每週，weekday 0–6
```

時間以伺服器的時區為準，由 `TZ` 環境變數決定。

### 執行

```txt
每一次執行都是一個 type 為 sync 的 task，進度、取消與結果都在任務清單裡
由映像檔內建的 rclone 執行，全程在使用者空間，不需要掛載
同一筆同步工作同時只會有一次執行
來源與目的地不能是同一個 root 裡互相包含的資料夾
Kago 自己的 `.kago-*`（垃圾桶、還沒寫完的檔案）在兩端都不參與同步
每筆同步工作保留最近 20 次執行的結果
```

### 權限

```txt
來源所在的位置：view
目的地所在的位置：edit
儲存同步工作時就檢查，不等到執行時才失敗
每次執行前重新檢查
```

每個人管理自己的同步工作，ADMIN 看得到所有人的。

排程的執行以建立者的身分進行。建立者被停用或失去權限時，那一次執行會略過，並寫進 audit log。

### API

```txt
GET    /api/sync-jobs
POST   /api/sync-jobs
PUT    /api/sync-jobs/:id
DELETE /api/sync-jobs/:id
POST   /api/sync-jobs/:id/run
GET    /api/sync-jobs/:id/runs
GET    /api/sync-jobs/:id/trial
```

**失敗的原因。** 失敗的執行帶 `error_code` 與 `error_detail`（其餘為 null）：`error_code` 是失敗種類的代碼（見 §42-1 的 `RunFailureCode`，同步會用到 `permission`、`no_space`、`not_found`、`unreachable`、`misconfigured`、`source_empty`、`unknown`），`error_detail` 是 rclone 最後一行有意義的話，已去掉路徑、位址與主機名稱。另有 `began_at`（離開佇列、開始執行的時間；`finished_at - began_at` 是花的時間）。原因寫在 `task_failures`，task 還在時從那裡讀，被下一次執行取代時複製到 `sync_runs`。同步沒有逐檔的結果，rclone 的錯誤只回報到整次執行。

## 42-1. 轉檔

三件事共用同一套 ffmpeg 參數（`lib/convert.ts`）與同一個服務（`services/convert.service.ts`）：使用者挑檔案轉檔、存起來的自動轉檔，以及把軌道重新包成 MKV。它們都是 task（`convert`、`remux`），但不從 `POST /api/tasks` 建立。

### 轉檔規格

```ts
type ConvertSpec = {
  format: string;                 // 新檔名的副檔名，也決定種類
  height: number | null;          // 影片的最大高度，或圖片的最長邊；只縮小不放大
  videoCodec: "auto" | "copy" | "h264" | "hevc" | "av1" | "vp9";
  crf: number | null;             // 編碼器自己的刻度，null 用各編碼器的預設
  fps: number | null;
  audioCodec: "auto" | "copy" | "aac" | "opus" | "mp3" | "flac" | "ac3";
  audioBitrate: number | null;    // kbps
  quality: number | null;         // JPEG / WebP / AVIF，1 到 100
  hardware: boolean;              // 預設 true
};
```

```txt
影片  mp4 mkv mov webm
音訊  mp3 m4a flac opus ogg wav
圖片  jpg png webp avif gif
```

只有 `format` 必填。介面上只露出格式與解析度，其餘收在「進階」。

`videoCodec: "auto"` 的規則：沒有要求縮小、改影格率或指定 CRF，而且新容器裝得下原本的編碼，就直接搬過去（`-c:v copy`）；否則重新編碼，WebM 用 VP9，10-bit 的來源用 H.265 並維持 10-bit，其餘用 H.264。`audioCodec: "auto"` 同理，每一條音軌各自判斷，裝不下的轉成 AAC（WebM 是 Opus）。

字幕：MKV 全部照搬（`mov_text` 轉成 SRT），MP4 / MOV 只留文字字幕並轉成 `mov_text`，WebM 轉成 WebVTT。MKV 另外保留附件（字型）。

跨種類：影片可以轉成音訊格式（取第一條音軌）、GIF 或單張圖片；GIF 可以轉成影片格式。

`GET /api/convert/support` 回報這台伺服器做得出哪些格式與編碼（看 `ffmpeg -encoders`），以及有沒有可用的 GPU；介面不列出做不出來的。

交給 ffmpeg 的來源一律經過 `guardedInput`，只收 `MEDIA_FORMATS` 與 `PICTURE_FORMATS`；重新打包時外部字幕只收 `SUBTITLE_FORMATS`。

### 寫入

輸出先寫到暫存檔，完成後才改名到定位：本機位置是目的地資料夾裡的 `.kago-convert-*`（`isSystemFile` 會把它從列表藏起來，改名不必跨磁碟），遠端位置是 `/app-data/temp/convert`，完成後經 rclone 上傳。取消或失敗時暫存檔會刪除。

ffmpeg 讀到一半就斷掉的來源也會以成功結束，所以改名之前先核對輸出（`assertWhole`）：ffmpeg 沒有回報輸入中斷，影片、音訊與 GIF 處理到的位置不比來源的結尾早超過 2 秒或 2%（取較大者），圖片的邊長不比應有的少一成以上。不符就是 `incomplete`，不留下輸出，也不動原檔。結尾只看檔頭寫明長度的容器，MP3、AAC 這類由 ffmpeg 估算的不比。HEIC 的大圖由許多小圖塊拼成，以 stream group 整張解出；ffmpeg 讀不出 stream group（7.1 以前）時算 `unsupported`。

新檔名是來源的主檔名加上新的副檔名；目的地已有同名的檔案時加上 `(2)`、`(3)`，不覆蓋任何東西。

### 硬體加速

`lib/convert-accel.ts` 在第一次用到時偵測，順序是 NVENC → VAAPI（每個 render node）→ VideoToolbox，每一種編碼（H.264、H.265、AV1）各試編一小段，留下第一個至少做得出一種的裝置。沿用 `TRANSCODE_HWACCEL` 與 `TRANSCODE_VAAPI_DEVICE`。

`hardware` 為 true 而且影片要重新編碼時：解碼交給 GPU（畫面回到系統記憶體做濾鏡，GPU 解不了的來源會安靜地退回 CPU）；所選的編碼 GPU 做得出來就在 GPU 上編，否則用軟體編碼器。CRF 換算成各裝置的品質參數（NVENC `-cq`、VAAPI `-qp`、VideoToolbox `-q:v`），只是相近。GPU 那一次失敗時，同一個檔案以軟體重做一次。

### 自動轉檔

```ts
type ConvertJob = {
  name: string;
  input: { rootSlug: string; path: string };
  destination: { rootSlug: string; path: string };
  spec: ConvertSpec;
  options: {
    keepSmaller: boolean;               // 轉完沒有比較小時，改送原始檔案
    after: "keep" | "trash" | "delete"; // 來源檔案處理完之後
    copyOthers: boolean;                // 不是媒體的檔案也帶過去
    extensions: string[] | null;        // 要轉檔的副檔名；null 依格式種類
  };
  watch: boolean;
};
```

每一次執行是一個 `convert` task，`destination` 欄位裡帶著 `job`。執行時走過整個輸入資料夾（略過以 `.` 開頭與系統檔案），挑出：

```txt
副檔名在 extensions 裡的檔案（null 時依格式種類：影片格式是影片與 GIF；音訊格式是音訊；圖片格式是圖片）
copyOthers 開啟時的其餘檔案（原樣複製）
目的地對應的資料夾裡還沒有它的轉檔結果、也沒有它本身的
修改時間早於 20 秒前的
```

輸出放在目的地底下與來源相同的相對路徑，缺的資料夾逐層建立。

哪些檔案已經處理過只看目的地，所以 `after` 是 `keep` 時留下的檔案不會再轉一次，重試也和重新執行一樣；`trash` 走位置自己的垃圾桶，`delete` 直接刪除。失敗的檔案從 `convert_run_files` 認出來，大小沒變就不再試，直到它被改過、有人手動執行，或伺服器重新啟動；只要有一個失敗，那次 task 就以失敗結束。

**監看**（`watch`）：主執行緒每 30 秒看一次每個開啟監看的工作，有檔案在等、而且大小與上一次看的時候相同，就以建立者的身分排入一次執行。上一次執行還沒結束時不重複排。建立者被停用、資料夾不見或失去權限時略過，原因寫進 audit log 一次。

**複製資料夾結構**：把目的地底下的每一個資料夾建到輸入資料夾，不含檔案，最多 20,000 個。

輸入資料夾與目的地在同一個位置時不能互相包含（輸出會被當成輸入）。

### 重新打包（MKV 軌道編輯）

```ts
type RemuxInput = {
  source: { rootSlug: string; path: string };
  name: string;                 // 新檔名，放在來源旁邊；已存在時拒絕
  title?: string;
  tracks: Array<
    | { from: "source"; kind: "video" | "audio" | "subtitle"; index: number }  // 在同種類的軌道裡排第幾
    | { from: "file"; kind: "audio" | "subtitle"; file: { rootSlug: string; path: string } }
  > /* 每一條另有 language、title、default、forced */;
  attachments: boolean;
  chapters: boolean;
};
```

全部 `-c copy`，只有 `mov_text` 字幕轉成 SRT。沒有送出 `language` 或 `title` 的軌道保留原本的。外部檔案各取第一條音軌或字幕。

### 權限

```txt
轉檔      來源的檢視權限、目的地資料夾的編輯權限
自動轉檔  輸入資料夾的檢視權限（after 不是 keep 時是編輯權限）、目的地的編輯權限
重新打包  來源與外部檔案的檢視權限、來源所在資料夾的編輯權限
```

建立時檢查一次，worker 執行時再檢查一次。自動轉檔只有建立者與 ADMIN 看得到、改得了。

### API

```txt
GET    /api/convert/support
POST   /api/convert                    { sources, destination, spec }
POST   /api/remux
GET    /api/convert-jobs
POST   /api/convert-jobs
PUT    /api/convert-jobs/:id
DELETE /api/convert-jobs/:id
POST   /api/convert-jobs/:id/run       手動執行，之前失敗的檔案會再試
POST   /api/convert-jobs/:id/structure 複製資料夾結構
GET    /api/convert-jobs/:id/runs
GET    /api/convert-jobs/:id/runs/:taskId/files
```

**執行紀錄。** `ConvertRun` 有 `converted`／`copied`／`failed`／`skipped` 的數量、`size_in`／`size_out`、`began_at`（開始執行的時間，與排入佇列的 `started_at` 分開）、`error_code`／`error_detail`。`error_code` 只在整次執行失敗時有值（工作設定有誤、資料夾不見、目的地唯讀）；只有部分檔案失敗時為 null，原因看各檔。`ConvertRunFile` 的 `status` 是 `converted`、`copied`、`failed` 或 `skipped`：

```txt
failed   error_code + error_detail  （ffmpeg 最後一行有意義的話，已去掉路徑、位址與主機名稱）
skipped  skip_reason: too_new（20 秒內改過）、busy（另一個 task 正在寫）、failed_earlier（失敗過，之後沒改）
```

已轉過或不符合規則的檔案不記錄。舊資料庫升級時補欄位，舊的列回傳 null。

`RunFailureCode`：

```txt
unreadable       檔案損毀或不是媒體
unsupported      編碼或容器在這裡轉不了
no_space         磁碟（或遠端）滿了、超過配額
permission       伺服器帳號（或遠端的帳號）沒有權限，含唯讀資料夾
exists           目的地有東西擋著
not_found        工作指的資料夾不見了
unreachable      遠端位置沒有回應
misconfigured    工作本身有誤（資料夾互相包含、不是資料夾、設定無法解析）
source_empty     鏡像同步的來源是空的，目的地卻有東西（只有同步會用到）
incomplete       轉出來的內容比來源少（來源中斷，或沒能讀到結尾），原檔保留
changed          來源在轉檔時被改動，原檔保留
busy             另一個 task 正在寫這個檔案
timeout          讀這個檔案花太久
encoder_missing  這台伺服器的 ffmpeg 做不出所選格式，或沒有安裝
unknown          其他
```

轉完之後搬到垃圾桶或刪除原檔那一步失敗，也算該檔失敗，`error_detail` 會說轉檔已經完成、是原檔沒處理掉。

## 42-2. 外掛

外掛替某些副檔名提供預覽視窗。一個外掛是一個資料夾：`package.json` 的 `kago` 欄位寫明 `api`（目前是 1）、`title` 與 `previewers`，建置好的檔案在 `dist/`。每個 previewer 寫明它開的副檔名與入口檔，可以再寫 `companions`（同一段錄影的另一個檔案，由檔名替換找到）與 `panorama`（可以請伺服器把 360° 錄影接成全景）。

```txt
伺服器啟動時依序讀兩個地方：Kago 內建的 plugins/，以及 /app-data/plugins
api 版本不符、manifest 不合格、dist 裡沒有入口檔的資料夾略過，理由寫進 log；伺服器照常啟動
同一個副檔名歸先載入的外掛
GET /api/plugins 回傳各個 previewer 的副檔名、標題與入口網址
外掛的檔案從 /_kago/plugin/<token>/ 提供，token 隨外掛版本與每次啟動改變
```

外掛的頁面在 sandbox 的 iframe 裡執行。CSP 只放行它自己的檔案、`blob:` 與 `data:`，所以它連不到網路，也呼叫不到 Kago 的 API。它需要的東西都以 `postMessage` 向開它的視窗要：讀檔案的某一段、讀同伴檔案、主題與語言、下載、全景，以及存幾個字串。

`packages/plugin-sdk` 包好這套訊息。`connect()` 回傳上面這些能力；`@kago/plugin-sdk/player` 是 Kago 播放器的鍵盤操作與時間的寫法，外掛自己畫的播放器用它，按鍵和 Kago 的播放器一樣；`kago.css` 與 `player-look.css` 是樣式。

內建兩個外掛：

```txt
plugins/video-360     360° 影片（.insv、.osv），需要以 HTTPS 開啟 Kago；全景由 POST /api/media/panoramas 接出來
plugins/splat-viewer  高斯潑濺場景（.ply、.sog、.splat）
```

## 43. API 規格

路由依領域分檔放在 `apps/server/src/http/`，由 `app.ts` 註冊，輸入一律以 Zod 驗證。除了登入、初始化與公開分享（`/s/*`）以外都需要登入；標示「ADMIN」的只有管理員能呼叫。

`/api` 與 `/s` 底下 GET 以外的請求必須帶 `x-kago-csrf: 1` 標頭。

### Auth

```txt
GET    /api/auth/setup              是否還需要建立第一位管理員，以及單一登入的公開資訊
POST   /api/auth/setup
POST   /api/auth/login
POST   /api/auth/logout
GET    /api/auth/me
POST   /api/auth/password           改自己的密碼
GET    /api/admins                  管理員的名字與 Email，給「請求存取」用
```

### Single sign-on

```txt
GET    /api/auth/oidc/start
GET    /api/auth/oidc/callback
POST   /api/auth/oidc/link          把一個身分綁到目前登入的帳號
GET    /api/auth/identities
DELETE /api/auth/identities/:id
GET    /api/sso                     ADMIN
PUT    /api/sso                     ADMIN
POST   /api/sso/test                ADMIN
```

### Workspace 與個人設定

```txt
GET    /api/workspace
PUT    /api/workspace
GET    /api/settings
PATCH  /api/settings
PUT    /api/folder-views
DELETE /api/folder-views
GET    /api/wallpaper
POST   /api/wallpaper
DELETE /api/wallpaper
GET    /api/users/:id/avatar
POST   /api/avatar
DELETE /api/avatar
GET    /api/archive-passwords
POST   /api/archive-passwords
DELETE /api/archive-passwords/:id
```

### Files

```txt
GET    /api/fs/list?rootSlug=photos&path=/Japan
GET    /api/fs/search?rootSlug=photos&path=/Japan&q=tokyo   以檔名搜尋資料夾底下的項目
GET    /api/fs/meta?rootSlug=photos&path=/Japan/a.jpg
GET    /api/fs/size?rootSlug=photos&path=/Japan    資料夾裡所有檔案的總大小與數量，現算
GET    /api/fs/download?rootSlug=photos&path=/Japan/a.jpg
GET    /api/fs/download-zip          一或多個項目串流成一個 zip
GET    /api/fs/preview?rootSlug=photos&path=/Japan/a.jpg
GET    /api/fs/thumbnail?rootSlug=photos&path=/Japan/a.jpg
GET    /api/fs/image                 瀏覽器畫不出來的圖片（HEIF、相機 RAW…）轉出來的版本
GET    /api/fs/exif
GET    /api/fs/archive               zip 裡的項目清單
GET    /api/fs/sqlite
GET    /api/fs/sqlite/rows
PUT    /api/fs/content               儲存文字檔
PUT    /api/fs/tags
POST   /api/fs/upload
POST   /api/fs/mkdir
POST   /api/fs/rename
POST   /api/fs/rename-many         批次重新命名：一次最多 1000 個，名稱可互換，全部成功或全部不動
```

### Media

```txt
GET    /api/media/info
GET    /api/media/subtitles
GET    /api/media/subtitle
GET    /api/media/attachment         影片附帶的字型
GET    /api/media/cover
GET    /api/media/audio
GET    /api/media/storyboard         時間軸預覽圖
GET    /api/media/storyboard/sheet
POST   /api/media/sessions           開始一段轉檔
POST   /api/media/sessions/:id/prewarm
GET    /api/media/sessions/:id/:file HLS 的播放清單與片段
DELETE /api/media/sessions/:id
POST   /api/media/panoramas          把 360° 錄影接成全景（見 §42-2）
```

### Tasks

```txt
POST   /api/tasks
GET    /api/tasks
DELETE /api/tasks                    清除已經結束的任務
GET    /api/tasks/:id
POST   /api/tasks/conflicts          複製、搬移前列出目的地已有的同名項目
POST   /api/tasks/:id/cancel
POST   /api/tasks/:id/retry
POST   /api/tasks/:id/pause
POST   /api/tasks/:id/resume
```

### Trash

```txt
GET    /api/trash                    kind、size、item_count、deletion_id、deleter
DELETE /api/trash                    清空
POST   /api/trash/cost
POST   /api/trash/:id/restore
```

### Shelves

```txt
GET    /api/shelves
POST   /api/shelves
POST   /api/shelves/:id/items
DELETE /api/shelves/:id/items/:itemId
POST   /api/shelves/:id/tasks
```

### Users

```txt
GET    /api/users                           ADMIN
POST   /api/users                           ADMIN
PATCH  /api/users/:id                       ADMIN
POST   /api/users/:id/password              ADMIN
DELETE /api/users/:id/identities/:identityId ADMIN
```

### Groups

```txt
GET    /api/groups                          ADMIN
POST   /api/groups                          ADMIN
PATCH  /api/groups/:id                      ADMIN
DELETE /api/groups/:id                      ADMIN
POST   /api/groups/:id/members              ADMIN
DELETE /api/groups/:id/members/:userId      ADMIN
```

### Permissions

```txt
GET    /api/permissions?rootId=...
PUT    /api/permissions
```

`PUT` 設定一個 principal 在一個 root 的 level：

```json
{ "principalType": "group", "principalId": "...", "rootId": "...", "level": "view" }
```

`level` 為 `null` 時移除規則。

```txt
只有 ADMIN 可以呼叫
```

### Roots 與遠端位置

```txt
GET    /api/roots                   目前使用者看得到的位置
PATCH  /api/roots/:id               ADMIN：名稱、唯讀
GET    /api/storage                 ADMIN：各位置的種類、位址與磁碟狀態
POST   /api/storage/test            ADMIN：測試遠端連線
GET    /api/storage/ssh-key         ADMIN：Kago 的 SSH 公鑰
POST   /api/roots/remote            ADMIN
PUT    /api/roots/:id/remote        ADMIN
DELETE /api/roots/:id               ADMIN：只能移除遠端位置
```

### Sync

見 §42。

### Convert

見 §42-1。

### 應用程式捷徑

```txt
GET    /api/external-apps
POST   /api/external-apps
PUT    /api/external-apps/order
PUT    /api/external-apps/:id
DELETE /api/external-apps/:id
GET    /api/external-apps/:id/icon
GET    /api/external-apps/:id/open
GET    /api/external-apps/:id/frame
POST   /api/external-apps/probe     這個網址允不允許被嵌入
GET    /api/app-icons               依名稱推薦圖示
GET    /api/app-icons/:source/:name
GET    /api/plugins                 外掛提供的預覽視窗（見 §42-2）
```

### Shares

```txt
GET    /api/shares
POST   /api/shares
PATCH  /api/shares/:id
POST   /api/shares/:id/rotate
DELETE /api/shares/:id

GET    /s/:token
POST   /s/:token/auth
GET    /s/:token/list         ?path&offset&limit&sortBy&direction   資料夾分享
GET    /s/:token/download     ?path                                 資料夾分享要 path
GET    /s/:token/preview      ?path
GET    /s/:token/thumbnail    ?path&size
GET    /s/:token/zip          ?path                                 資料夾分享，download 模式
POST   /s/:token/upload
```

### Audit

```txt
GET /api/audit                      ADMIN
GET /api/audit/runs/:id             ADMIN
```

`GET /api/audit` 一列一組連發，新的在前。參數：`limit`、`before`（上一頁最後一列的 `<created_at>:<id>`）、`actor`（使用者 id、`system` 或 `share_link`）、`action`、`category`、`result`（可用逗號列出多個）、`important=true`（略過低訊號的列）、`from`／`to`（unix 秒，含頭不含尾）、`q`（人名、email、路徑、位置名稱，以及 `target_json` 裡的字串）。`GET /api/audit/runs/:id` 回傳一組連發的全部成員，`id` 是列上 `burst.id`。

### Events

```txt
GET /ws
```

### 內部

```txt
GET /api/internal/blob/:root/:signature/*   ffmpeg 讀取遠端檔案用；只接受本機連線，網址為單一檔案簽章
```

## 44. 安全需求

必須實作：

```txt
session cookie
HttpOnly
Secure when HTTPS
SameSite=Lax
password hash
session token 只存 hash；share token 以 hash 查找，另存以 storage.key 加密的一份
CSRF 防護：/api 與 /s 底下 GET 以外的請求必須帶自訂標頭
WebSocket 檢查 Origin
path traversal 防護
upload filename validation
audit log
deny-by-default authorization
server-side permission check
worker-side permission revalidation
存進資料庫的密鑰（遠端位置的連線設定、單一登入的 secret 與 refresh token、捷徑與壓縮檔的密碼、分享連結的 token）一律先以 storage.key 加密
```

檔案上傳限制：

```txt
禁止 null byte
禁止 /
禁止 ..
檔名最長 255
一次請求最多 20 個檔案
不限制單檔大小：直接串流寫入磁碟，不放進記憶體
不要把上傳檔案當 server executable
不要讓 upload path 逃出 root
檔名寫入時正規化成 NFC；比較名稱時也以 NFC 比較
```

解壓縮限制：

```txt
防止 zip slip
禁止壓縮檔 entry 使用絕對路徑
禁止壓縮檔 entry 使用 ../
解壓每個 entry 前都要 resolve safe destination
最多 10,000 個 entry
解開後最多 2 GiB，邊解邊算，不相信壓縮檔自己寫的大小
symlink entry 預設拒絕
```

猜密碼：

```txt
登入與分享連結的密碼，同一個位址對同一個帳號（或同一條連結）錯五次就得等
第一次等 30 秒，之後每次加倍，最多 15 分鐘
同一個位址不論對誰，15 分鐘內錯 50 次也一樣
限制照位址算，別人亂猜不會把帳號的主人鎖在外面
沒有帳號的 email 也照樣比對一組密碼，回應的快慢看不出哪些 email 有帳號
在反向代理後面要設 TRUST_PROXY，否則所有人都算成代理那一個位址
```

送出使用者的檔案：

```txt
使用者的檔案與由它做出來的東西（預覽、縮圖、轉出來的圖片、字幕、桌面背景），
回應一律帶 Content-Security-Policy: sandbox 與 nosniff
  => 直接開啟一個帶腳本的 SVG，也不會以 Kago 的身分執行
介面本身也帶 Content-Security-Policy：只執行自己的指令碼，不能被別的網站放進框架裡
```

交給 ffmpeg 的檔案：

```txt
限定每個使用者檔案能被當成什麼格式來讀（-format_whitelist）
限定只能從磁碟、或遠端位置在本機的那個位址讀（-protocol_whitelist）
  => 偽裝成媒體檔的播放清單不能讓伺服器替人讀出別的檔案
探測與取出字幕、封面有同時進行的上限，其餘排隊
```

單一登入：

```txt
Kago 只當 OpenID Connect 的 client：Authorization Code + PKCE
ID Token 驗簽，只接受非對稱演算法，並檢查 issuer、audience、期限與 nonce
綁定之後只認 issuer + subject
依 Email 併入既有帳號，只在提供者回報 email_verified: true 時
自動建立的帳號永遠不是管理員
密碼登入永遠保留在 /login?local=1
全部管理員都進不來時，在主機上執行 node dist/recover.js <email>
```

伺服器向外連線：

```txt
應用程式捷徑的圖示只來自兩個圖示庫或使用者上傳的檔案
Kago 不會從使用者填的網址抓東西，唯一的例外是確認它允不允許被嵌入，只讀回應的標頭
```

## 45. Audit log

記錄的動作：

```txt
帳號與登入
  setup_admin
  login_success
  login_failed
  logout
  session_revoked
  admin_recovery
  password_change
  password_reset
  user_create
  user_update
  user_disable
  set_avatar
  sso_update
  transcode_device_update
  sso_link
  sso_unlink

群組、位置、權限
  group_create
  group_rename
  group_delete
  group_member_add
  group_member_remove
  root_create
  root_update
  root_delete
  permission_change
  permission_denied

檔案
  upload
  mkdir
  rename
  edit
  copy
  move
  delete
  delete_to_trash
  restore_trash
  trash_empty
  compress
  extract
  download
  download_zip
  tag_update

任務與同步
  create_task
  task_start
  task_failed
  task_cancel
  task_pause
  task_resume
  task_retry
  tasks_clear
  sync
  sync_job_create
  sync_job_update
  sync_job_delete
  sync_job_skipped
  convert
  remux
  convert_structure
  convert_job_create
  convert_job_update
  convert_job_delete
  convert_job_skipped

分享
  create_share
  update_share
  disable_share
  rotate_share
  delete_share
  share_auth_failed
  download_via_share
  download_zip_via_share
  upload_via_share

其他
  request_failed
  request_denied
  workspace_update
  set_wallpaper
  external_app_create
  external_app_update
  external_app_delete
```

每一筆記下是誰（`user`、`share_link` 或 `system`）、做了什麼、在哪個位置的哪個路徑、結果（`success`、`failure`、`denied`）、IP 與瀏覽器。

每個動作屬於一個分類（`sign_in`、`account`、`permission`、`file`、`share`、`task`、`settings`、`system`），也有一個訊號等級：`normal`，或 `low`（縮圖、儲存桌面、登出、任務開始這類記錄用的紀錄）。表放在伺服器的 `lib/audit-actions.ts`，動作的型別在 contract 的 `AuditAction`，寫入時的 `action` 就是那個型別，所以新增動作不放進表就無法編譯。被拒絕的縮圖、預覽、圖示這類請求（`request_failed`、`request_denied`）也算 `low`；被拒絕的刪除與登入失敗不是。

縮圖不寫 audit log：一個資料夾的檔案一次要幾十張，看圖的人每張還要再要一次，會佔掉記錄的一半。預覽、看圖、`exif`、列出資料夾也不寫。被拒絕的縮圖照舊拒絕，並留下 `permission_denied` 一列。`thumbnail` 這個動作留在 `AuditAction` 與表裡（表的 `retiredActions`），因為以前寫下的列還在，它們仍然是 `low`；測試要求停寫的動作在原始碼裡找不到寫入，還在寫的動作找得到。

一次拒絕只寫一列：拒絕的那一方已經寫下 `permission_denied` 時，這個請求不再另寫 `request_denied`（`AppError` 的 `recorded`）；沒有人寫過的拒絕（例如缺少 CSRF 標頭）仍由請求自己寫。`request_failed` 沒說出對方要做什麼，管理員會處理的事各有自己的一列（登入失敗、被拒絕），所以它是 `low`，只有伺服器自己出錯（5xx）時才是 `normal`。

同一個人、同一個動作、同一個結果、同樣的訊號等級，只要和上一列相隔不超過 60 秒，就併進同一組連發，一組最長一小時。列表一組只出一列（最新的那一列），上面有筆數、第一筆的時間，以及這一組去過的資料夾。路徑不同不會中斷一組。

不要只記成功，也要記失敗與拒絕。

任何人都能讓請求失敗，而每次失敗是一列紀錄，所以：

```txt
呼叫端寫進來的東西（瀏覽器名稱、路徑、email）存之前先截短
沒登入的同一個位址十分鐘內最多記 120 筆失敗
整份紀錄只留最新的五十萬筆，每天修剪一次
伺服器自己做的事（同步、任務、升級時移除的權限規則）沒有位址，一律照記
```

## 46. 範圍

最初的 MVP，全部已經完成：

```txt
Single Docker container
React + Vite frontend
Node.js Fastify backend
node:sqlite database
Fastify serve Vite static build
SPA fallback
admin 初始化
login / logout
users
groups
roots
root slug
workspace restore
window manager
multi FileWindow canvas
location permissions
file list
upload
download
mkdir
copy task
move task
delete-to-trash task
restore trash
zip compress task
unzip extract task
task progress
WebSocket task sync
shelf / 中轉區
DB tags（之後移除，改為存在檔案上的標籤，見 §41）
share links
audit logs
Base UI + Tailwind 基礎 UI
```

MVP 之後加入的：

```txt
視窗分頁、側邊欄資料夾樹、直欄檢視
資料夾各自記住的檢視方式
桌面圖示、桌面背景、頭貼
快速開啟（⌘K）
預覽視窗：圖片、影片、音樂、文字與程式碼、Markdown、PDF、Office、SQLite
影片即時轉檔、HDR、硬體加速、字幕與音軌
遠端位置（SMB、SFTP、WebDAV、FTP）
同步工作與排程
檔案轉檔、自動轉檔與監看、MKV 軌道編輯
轉檔的硬體加速與獨立的任務佇列
單一登入（OIDC）
應用程式捷徑
檔案標籤的讀寫
加密的 zip 與存起來的壓縮檔密碼
外掛：360° 影片與高斯潑濺場景的預覽
多國語言
窄螢幕
PUID / PGID / UMASK
```

仍然不做：

```txt
macOS native helper
拖移到桌面原生整合
Office 線上編輯
當 WebDAV / SMB server
全文搜尋
task resume
LDAP / SAML
OPA / Casbin
路徑級權限
```

## 47. 最初的實作順序

以下是專案開始時的實作順序，留作紀錄，全部已經完成。

```txt
1. 建立 monorepo 結構
2. 建立 Vite + React app
3. 建立 Fastify server
4. Fastify serve Vite production build
5. 建立 SPA fallback
6. 加入 node:sqlite DB 初始化
7. 建立 schema 與 migration
8. 建立 admin 初始化流程
9. 建立 auth / user / session 基礎
10. 建立 root service
11. 建立 path sandbox service
12. 建立 permission service 與 can()
13. 建立 workspace table 與 workspace API
14. 建立前端 WorkspaceCanvas
15. 建立 Window Manager
16. 建立 FileWindow
17. 建立 file list API
18. FileWindow 串接 file list API
19. 建立 task table 與 SQLite task queue
20. 建立 worker manager
21. 實作 copy / move / trash task
22. 實作 WebSocket task event
23. 實作 React task center
24. 實作 shelf / 中轉區
25. 實作 share links
26. 實作 DB tags（之後移除，見 §41）
27. 實作 audit log
28. 補 Dockerfile
29. 補 README 的 docker run 範例
```

## 48. 開發注意事項

```txt
所有 API route 都要使用 Zod 驗證 input
不要讓 API 接受實體路徑
不要把 /data path 回傳給前端
前端只看 rootSlug + logical path
Worker 不可以信任 task 裡的 path
Worker 執行前仍要 resolve safe path
Worker 不可以信任 task 建立時的權限
Worker 執行前仍要重新檢查目前權限
所有檔案修改動作都要寫 audit log
錯誤訊息不要暴露 host 實體路徑
預設不跟隨 symlink
前端權限控制只作為 UI 顯示，不能作為安全邊界
Workspace state 是檔案視窗狀態的 source of truth
URL 不存檔案路徑
TanStack Query 是資料快取
Zustand 只存 UI state
中轉區只存 reference，不複製檔案
WebSocket 只是通知，不是狀態來源
狀態來源永遠是 SQLite / API
```

## 49. 最小可用 Demo 定義

一個最小可用版本必須能做到：

```txt
docker run 啟動 Kago，/data 底下有 photos 與 private 兩個資料夾
第一次進入建立 admin
登入後進入 /
photos 與 private 自動成為兩個位置，不需要手動建立
沒有 workspace 時顯示沒有視窗的桌面
點「檔案」圖示建立第一個 FileWindow
在視窗左側的資料夾樹選 photos，FileWindow 顯示 /data/photos 的內容
進入 photos 裡的 2026 資料夾
關掉瀏覽器
重新開啟 Kago
自動還原 FileWindow，仍停留在 photos:/2026
可以開第二個 FileWindow
可以在兩個 FileWindow 間拖移檔案
drop 後顯示 複製到這裡 / 搬移到這裡 / 取消
建立 copy task 後，前端關閉仍繼續執行
重新開啟前端可以看到 task 狀態
可以把檔案加入 shelf
可以從 shelf 複製到任一 FileWindow 目前資料夾
可以上傳檔案
可以下載檔案
可以建立資料夾
可以建立使用者與群組
可以設定某群組只能檢視 photos 這個位置
沒有規則的使用者看不到也無法列出 private 這個位置
可以建立公開下載分享連結
audit log 能看到登入、下載、建立 task、權限拒絕紀錄
```

## 50. 一句話總結

Kago 是一個單 container、多人、多視窗、具備背景任務與權限管理的 NAS desktop workspace。

檔案路徑存在於：

```txt
FileWindow state
SQLite user_workspaces
API request rootSlug + logicalPath
```

檔案路徑不應存在於 browser URL。
