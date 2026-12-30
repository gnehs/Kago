import type { FsChanged } from "@kago/contract";
import { keepPreviousData, useInfiniteQuery, useMutation, useQueries, useQuery, useQueryClient, type Query, type QueryClient, type QueryKey, type UseQueryResult } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api, apiLines, ApiError, previewUrl, serverMessage } from "./client";
import { decodeSubtitle } from "../lib/subtitles";
import type { FileTask as WireFileTask } from "@kago/contract";
import { parseTask } from "../lib/taskModel";
import { withSpeeds } from "../lib/taskSpeed";
import { auditParams, AUDIT_PAGE, cursorOf, MEMBERS_FIRST, MEMBERS_MORE, type AuditScope } from "../lib/auditModel";
import { parentPath } from "../lib/paths";
import type { FileRef } from "../stores/clipboard";
import { keys } from "./keys";
import { leavingTest, leftTest, useLeavingStore } from "../stores/leaving";
import type { Actor, ArchiveListing, AuditLog, ConvertJob, ConvertRun, ConvertRunFile, ConvertSupport, ExternalApp, FileItem, FileList, FileMeta, FileTask, FolderSize, FrameVerdict, Group, ImageMetadata, LibraryIcon, MediaInfo, PermissionRule, PluginPreviewer, Root, ShareLink, Shelf, SqlitePage, Storyboard, SsoConfig, SsoIdentity, SsoInfo, SqliteTable, StorageInfo, SubtitleList, SyncJob, SyncRun, SyncTrial, TrashItem, UserAccount, WorkspaceState } from "../types/kago";

export function useSetupStatus() {
  return useQuery({ queryKey: keys.auth.setup(), queryFn: () => api<{ needsSetup: boolean; oidc: SsoInfo | null }>("/api/auth/setup") });
}

export function useMe() {
  return useQuery({ queryKey: keys.auth.me(), queryFn: () => api<{ user: Actor | null }>("/api/auth/me") });
}

/** The identities linked to the account signed in, and whether it can also sign in with a password. */
export function useIdentities() {
  return useQuery({ queryKey: keys.auth.identities(), queryFn: () => api<{ sso: SsoInfo | null; hasPassword: boolean; identities: SsoIdentity[] }>("/api/auth/identities") });
}

export function useSsoConfig() {
  return useQuery({ queryKey: keys.sso(), queryFn: () => api<SsoConfig>("/api/sso"), retry: false });
}

export function useUsers() {
  return useQuery({ queryKey: keys.users(), queryFn: () => api<UserAccount[]>("/api/users"), retry: false });
}

export function useAdminContacts(enabled = true) {
  return useQuery({ queryKey: keys.admins(), queryFn: () => api<Array<{ displayName: string; email: string }>>("/api/admins"), enabled });
}

export function useGroups() {
  return useQuery({ queryKey: keys.groups(), queryFn: () => api<Group[]>("/api/groups"), retry: false });
}

export function useRoots() {
  return useQuery({ queryKey: keys.roots(), queryFn: () => api<Root[]>("/api/roots") });
}

/** The kinds of remote location, the ones set up, whether the server can reach any at all, and what its disk allows in the local ones. Administrators only. */
export function useStorage() {
  return useQuery({ queryKey: keys.storage(), queryFn: () => api<StorageInfo>("/api/storage"), retry: false });
}

export function useConvertJobs() {
  // A run changes a job's last result without any event of its own.
  return useQuery({ queryKey: keys.convertJobs(), queryFn: () => api<ConvertJob[]>("/api/convert-jobs"), refetchInterval: 10_000 });
}

/** What the server can convert to. It does not change while the server runs. */
export function useConvertSupport(enabled = true) {
  return useQuery({ queryKey: keys.convertSupport(), queryFn: () => api<ConvertSupport>("/api/convert/support"), staleTime: Infinity, enabled });
}

export function useSyncJobs() {
  // A run changes a job's last result without any event of its own.
  return useQuery({ queryKey: keys.syncJobs(), queryFn: () => api<SyncJob[]>("/api/sync-jobs"), refetchInterval: 10_000 });
}

/** What a job's last trial run would have changed; asked for again whenever that run is another one. What was fetched stays while `enabled` is off. */
export function useSyncTrial(job: SyncJob | null, enabled = true) {
  return useQuery({ queryKey: keys.syncTrial(job?.id, job?.last_run_at), queryFn: () => api<SyncTrial>(`/api/sync-jobs/${job!.id}/trial`), enabled: enabled && job !== null });
}

/** A job's last runs, asked for again when another one starts and while one is still going. What was fetched stays while `enabled` is off. */
export function useSyncRuns(job: SyncJob | null, enabled = true) {
  return useQuery({ queryKey: keys.syncRuns(job?.id, job?.last_run_at, job?.last_status), queryFn: () => api<SyncRun[]>(`/api/sync-jobs/${job!.id}/runs`), enabled: enabled && job !== null });
}

/** An auto-convert's last runs, asked for again as `useSyncRuns` does. */
export function useConvertRuns(job: ConvertJob | null, enabled = true) {
  return useQuery({ queryKey: keys.convertRuns(job?.id, job?.last_run_at, job?.last_status), queryFn: () => api<ConvertRun[]>(`/api/convert-jobs/${job!.id}/runs`), enabled: enabled && job !== null });
}

/** The files a run dealt with, asked for again while it is still going. */
export function useConvertRunFiles(jobId: string, run: ConvertRun, enabled = true) {
  return useQuery({ queryKey: keys.convertRunFiles(jobId, run.task_id, run.status, run.bytes), queryFn: () => api<ConvertRunFile[]>(`/api/convert-jobs/${jobId}/runs/${run.task_id}/files`), enabled });
}

export function useSshKey(enabled = true) {
  return useQuery({ queryKey: keys.sshKey(), queryFn: () => api<{ publicKey: string }>("/api/storage/ssh-key"), enabled, retry: false, staleTime: Infinity });
}

export function useWorkspace() {
  return useQuery({ queryKey: keys.workspace(), queryFn: () => api<WorkspaceState>("/api/workspace") });
}

export function useSaveWorkspace() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (workspace: WorkspaceState) => api<WorkspaceState>("/api/workspace", { method: "PUT", body: JSON.stringify(workspace), quiet: true }),
    onSuccess: (workspace) => queryClient.setQueryData(keys.workspace(), workspace)
  });
}

/** A listing without the items already on their way out of it. */
function useWithoutLeaving() {
  const leaving = useLeavingStore((state) => state.tasks);
  return (list: FileList): FileList => {
    if (Object.keys(leaving).length === 0) return list;
    const isLeaving = leavingTest(leaving);
    return { ...list, items: list.items.filter((item) => !isLeaving(list.rootSlug, item.path)) };
  };
}

/**
 * Takes what a finished task carried away out of every listing kept, before they stop being hidden. A folder not on
 * screen is read again only once it is shown, and until that reading is whole it would show them back in place.
 * What was inside a folder that left goes with it, out of what a search found.
 */
export function dropLeft(client: QueryClient, left: FileRef[]) {
  if (left.length === 0) return;
  const gone = leftTest(left);
  client.setQueriesData<FileList>({ queryKey: keys.fs.lists() }, (list) =>
    // A listing that holds none of them is left as it is, rather than made to look newly read.
    list?.items?.some((item) => gone(list.rootSlug, item.path)) ? { ...list, items: list.items.filter((item) => !gone(list.rootSlug, item.path)) } : undefined
  );
}

/** Readings to be made once more when the one under way is over, by the key they are kept under. */
const rereads = new Map<string, Promise<unknown>>();

/**
 * Has what is kept under exactly this key asked for again where it is shown, without giving up a reading under way:
 * a large folder on a slow disk takes seconds to read, and starting over would throw that away. A reading begun
 * before the change may have missed it, though, so one more follows it.
 */
function refreshKey(client: QueryClient, queryKey: QueryKey): Promise<unknown> {
  const query = client.getQueryCache().find({ queryKey, exact: true });
  const again = () => client.invalidateQueries({ queryKey, exact: true }, { cancelRefetch: false });
  if (!query?.promise || query.state.fetchStatus !== "fetching") return again();
  let reread = rereads.get(query.queryHash);
  if (!reread) {
    reread = query.promise.catch(() => undefined).then(() => (rereads.delete(query.queryHash), again()));
    rereads.set(query.queryHash, reread);
  }
  return reread;
}

export type FolderChange = Omit<FsChanged, "type">;

const under = (path: string, folder: string) => path === folder || path.startsWith(folder === "/" ? "/" : `${folder}/`);

/**
 * Brings what is kept of a location up to date with a change in it. Listings shown are read again; ones not shown are
 * forgotten, so that they are read when shown rather than shown as they were, with what left still in place. How much
 * a folder holds changes with anything inside it.
 */
export function foldersChanged(client: QueryClient, { rootSlug, paths, gone = [], trees = [] }: FolderChange): Promise<unknown> {
  dropLeft(client, gone.map((path) => ({ rootSlug, path })));
  const wholly = [...gone, ...trees];
  const stale = (path: string) => paths.includes(path) || wholly.some((folder) => under(path, folder));
  const holds = (path: string) => [...paths, ...trees].some((changed) => under(changed, path));
  const work: Array<Promise<unknown>> = [];
  for (const query of client.getQueryCache().findAll({ queryKey: keys.fs.all() })) {
    const [, kind, slug, path, search] = query.queryKey as [string, string, unknown, unknown, unknown];
    if (slug !== rootSlug || typeof path !== "string") continue;
    if (kind === "list" && search === "search") {
      // A search goes on showing what it found; the next one made there searches again.
      if (holds(path)) void client.invalidateQueries({ queryKey: query.queryKey, exact: true, refetchType: "none" });
    } else if (kind === "list") {
      if (!stale(path)) continue;
      if (query.isActive()) work.push(refreshKey(client, query.queryKey));
      else client.removeQueries({ queryKey: query.queryKey, exact: true });
    } else if (kind === "size") {
      if (stale(path) || holds(path)) work.push(refreshKey(client, query.queryKey));
    } else if (kind === "meta") {
      // An item's tags and name are its own, and change with the folder it is in.
      if (stale(path) || paths.includes(parentPath(path))) work.push(refreshKey(client, query.queryKey));
    }
  }
  return Promise.all(work);
}

/**
 * What arrived of a listing or search before it was left is kept as though it were all there was, and as freshly
 * read: it is only ever good for showing while the rest is on its way, so coming back reads it again. A whole one
 * is fresh for the second every query is.
 */
const untilWhole = (query: Query<FileList> | Query<FolderSearch>) => (query.state.data?.partial ? 0 : 1000);

type FileListLine =Omit<FileList, "items"> | { items: FileItem[] } | { done: true } | { error: string; code?: string };

/**
 * A folder's listing, read as the server sends it. One opened for the first time fills while it is read, so the
 * first of a very large folder is there long before the last; one already shown stays as it is until its new listing is whole.
 */
function fileListQuery(client: QueryClient, rootSlug: string, path: string) {
  const queryKey = keys.fs.list(rootSlug, path);
  return {
    queryKey,
    queryFn: async ({ signal }: { signal: AbortSignal }): Promise<FileList> => {
      const filling = client.getQueryData<FileList>(queryKey)?.partial !== false;
      const items: FileItem[] = [];
      let folder: Omit<FileList, "items"> | undefined;
      let whole = false;
      let shown = 0;
      for await (const line of apiLines<FileListLine>(`/api/fs/list?${new URLSearchParams({ rootSlug, path }).toString()}`, signal)) {
        if ("error" in line) throw new ApiError(serverMessage(line.error), line.code ?? "REQUEST_FAILED", 500);
        if ("done" in line) whole = true;
        else if (!("items" in line)) folder = line;
        else {
          for (const item of line.items) items.push(item);
          // Every showing sorts the folder again, so the more there is, the longer until the next.
          if (filling && folder && performance.now() - shown >= Math.max(250, items.length / 100)) {
            client.setQueryData<FileList>(queryKey, { ...folder, items: [...items], partial: true });
            shown = performance.now();
          }
        }
      }
      // An answer cut short has no last line.
      if (!folder || !whole) throw new ApiError(serverMessage(undefined), "REQUEST_FAILED", 500);
      return { ...folder, items, partial: false };
    },
    staleTime: untilWhole
  };
}

export function useFileList(rootSlug: string, path: string, enabled = true) {
  const select = useWithoutLeaving();
  return useQuery({ ...fileListQuery(useQueryClient(), rootSlug, path), select, enabled });
}

export type FolderSearch = Omit<FileList, "partial"> & { query: string; partial: boolean; truncated: boolean };

type FolderSearchLine = Omit<FileList, "items" | "partial"> | { items: FileItem[] } | { done: true; truncated: boolean } | { error: string; code?: string };

/** What a folder and the folders inside it hold whose name has every word of `query` in it, shown as it is found. */
function folderSearchQuery(client: QueryClient, rootSlug: string, path: string, query: string) {
  const queryKey = keys.fs.search(rootSlug, path, query);
  return {
    queryKey,
    queryFn: async ({ signal }: { signal: AbortSignal }): Promise<FolderSearch> => {
      const items: FileItem[] = [];
      let folder: Omit<FileList, "items" | "partial"> | undefined;
      let shown = 0;
      for await (const line of apiLines<FolderSearchLine>(`/api/fs/search?${new URLSearchParams({ rootSlug, path, q: query }).toString()}`, signal)) {
        if ("error" in line) throw new ApiError(serverMessage(line.error), line.code ?? "REQUEST_FAILED", 500);
        if ("done" in line) return { ...folder!, query, items, partial: false, truncated: line.truncated };
        if (!("items" in line)) folder = line;
        else {
          items.push(...line.items);
          if (folder && performance.now() - shown >= 250) {
            client.setQueryData<FolderSearch>(queryKey, { ...folder, query, items: [...items], partial: true, truncated: false });
            shown = performance.now();
          }
        }
      }
      // An answer cut short has no last line.
      throw new ApiError(serverMessage(undefined), "REQUEST_FAILED", 500);
    },
    enabled: query.length > 0,
    staleTime: untilWhole,
    retry: false
  };
}

/** Searches one folder. Kept under the folder's own listing, so whatever refreshes the folder searches it again. */
export function useFolderSearch(rootSlug: string, path: string, query: string) {
  const select = useWithoutLeaving();
  return useQuery({
    ...folderSearchQuery(useQueryClient(), rootSlug, path, query),
    select: (search: FolderSearch) => ({ ...search, ...select({ ...search }) }),
    // Typing on keeps the matches of what was typed before until there are new ones.
    placeholderData: keepPreviousData
  });
}

const everywhere = (results: UseQueryResult<FolderSearch>[]) => ({
  items: results.flatMap(({ data }) => data?.items.map((item) => ({ rootSlug: data.rootSlug, item })) ?? []),
  pending: results.some((result) => result.isLoading || Boolean(result.data?.partial)),
  failed: results.some((result) => result.isError)
});

/** Searches several locations from their tops at once. */
export function useEverywhereSearch(rootSlugs: string[], query: string) {
  const client = useQueryClient();
  return useQueries({ queries: rootSlugs.map((slug) => folderSearchQuery(client, slug, "/", query)), combine: everywhere });
}

/** What is known of a folder's contents: `loading` while there is none or only the first of it, `failed` when it could not be read whole. */
export type FolderContents = { items?: FileItem[]; loading: boolean; failed: boolean };

const folderContents = (results: UseQueryResult<FileList>[]): FolderContents[] =>
  results.map((result) => ({ items: result.data?.items, loading: !result.isError && (!result.data || result.data.partial), failed: result.isError }));

/** The contents of several folders at once, in the order asked. */
export function useFolderContents(rootSlug: string, paths: string[]) {
  const select = useWithoutLeaving();
  const client = useQueryClient();
  return useQueries({
    // Same keys as `useFileList`, so whatever refreshes a folder's window refreshes it here too.
    queries: paths.map((path) => ({ ...fileListQuery(client, rootSlug, path), select })),
    combine: folderContents
  });
}

export function useFileMeta(rootSlug: string, path: string, enabled = true) {
  return useQuery({
    queryKey: keys.fs.meta(rootSlug, path),
    queryFn: () => api<FileMeta>(`/api/fs/meta?${new URLSearchParams({ rootSlug, path }).toString()}`),
    enabled
  });
}

/** How much a folder holds, which the server reads the whole folder to tell: asked only where it is shown, and given up when that goes away. */
export function useFolderSize(rootSlug: string, path: string, enabled = true) {
  return useQuery({
    queryKey: keys.fs.size(rootSlug, path),
    queryFn: ({ signal }) => api<FolderSize>(`/api/fs/size?${new URLSearchParams({ rootSlug, path }).toString()}`, { signal }),
    enabled,
    // Coming back to a folder just measured does not measure it again.
    staleTime: 60_000,
    retry: false
  });
}

/**
 * A file as it is now. What is read from a file is asked under its mtime as well as its path, so one replaced on disk
 * under the same name is read again rather than answered from what was read of the old one.
 */
export type FileVersion = { path: string; mtime: number | undefined };

export function useSqliteOverview(rootSlug: string, { path, mtime }: FileVersion) {
  return useQuery({
    queryKey: keys.fs.sqlite(rootSlug, path, mtime),
    queryFn: () => api<{ tables: SqliteTable[] }>(`/api/fs/sqlite?${new URLSearchParams({ rootSlug, path }).toString()}`),
    retry: false
  });
}

export function useArchiveEntries(rootSlug: string, { path, mtime }: FileVersion) {
  return useQuery({
    queryKey: keys.fs.archive(rootSlug, path, mtime),
    queryFn: () => api<ArchiveListing>(`/api/fs/archive?${new URLSearchParams({ rootSlug, path }).toString()}`),
    retry: false
  });
}

export function useSqliteRows(rootSlug: string, { path, mtime }: FileVersion, table: string | undefined, offset: number, limit: number) {
  return useQuery({
    queryKey: keys.fs.sqliteRows(rootSlug, path, mtime, table, offset, limit),
    queryFn: () => api<SqlitePage>(`/api/fs/sqlite/rows?${new URLSearchParams({ rootSlug, path, table: table!, offset: String(offset), limit: String(limit) }).toString()}`),
    enabled: table !== undefined,
    retry: false,
    // Turning the page keeps the rows on screen until the next ones arrive.
    placeholderData: keepPreviousData
  });
}

export function useImageMetadata(rootSlug: string, path: string, enabled = true) {
  return useQuery({
    queryKey: keys.fs.exif(rootSlug, path),
    queryFn: () => api<ImageMetadata>(`/api/fs/exif?${new URLSearchParams({ rootSlug, path }).toString()}`),
    enabled,
    retry: false,
    staleTime: 60_000
  });
}

const mediaInfoQuery = (rootSlug: string, { path, mtime }: FileVersion) => ({
  queryKey: keys.media.info(rootSlug, path, mtime),
  queryFn: () => api<MediaInfo>(`/api/media/info?${new URLSearchParams({ rootSlug, path }).toString()}`),
  retry: false,
  staleTime: 60_000
});

export function useMediaInfo(rootSlug: string, file: FileVersion, enabled = true) {
  return useQuery({ ...mediaInfoQuery(rootSlug, file), enabled });
}

/** Asks what a media file holds before it is opened. */
export function useFetchMediaInfo() {
  const client = useQueryClient();
  return (rootSlug: string, file: FileVersion) => client.fetchQuery(mediaInfoQuery(rootSlug, file));
}

/** The pictures for a video's timeline. Asking is what has them made, so it is asked again until they are. */
export function useStoryboard(rootSlug: string, { path, mtime }: FileVersion, enabled = true) {
  return useQuery({
    queryKey: keys.media.storyboard(rootSlug, path, mtime),
    queryFn: () => api<Storyboard>(`/api/media/storyboard?${new URLSearchParams({ rootSlug, path }).toString()}`),
    enabled,
    retry: false,
    staleTime: 60_000,
    refetchInterval: (query) => (query.state.data?.status === "pending" ? 15_000 : false)
  });
}

/** How many files are asked about at once when a whole album is. */
const INFO_WINDOW = 4;
const mediaInfos = (results: UseQueryResult<MediaInfo>[]) => ({ data: results.map((result) => result.data), settled: results.filter((result) => !result.isPending).length });

/**
 * What is known about each of several files, in the order asked. They are read a few at a time, in order,
 * so opening one song of a large folder does not set the server probing all of it at once.
 */
export function useMediaInfos(rootSlug: string, files: FileVersion[]) {
  const [reach, setReach] = useState(INFO_WINDOW);
  const { data, settled } = useQueries({
    // Same keys as `useMediaInfo`, so a file asked about either way is asked about once.
    queries: files.map((file, index) => ({ ...mediaInfoQuery(rootSlug, file), enabled: index < reach })),
    combine: mediaInfos
  });
  useEffect(() => {
    if (settled + INFO_WINDOW > reach && reach < files.length) setReach(settled + INFO_WINDOW);
  }, [settled, reach, files.length]);
  return data;
}

export function useSubtitles(rootSlug: string, { path, mtime }: FileVersion) {
  return useQuery({
    queryKey: keys.media.subtitles(rootSlug, path, mtime),
    queryFn: () => api<SubtitleList>(`/api/media/subtitles?${new URLSearchParams({ rootSlug, path }).toString()}`),
    retry: false,
    staleTime: 60_000
  });
}

const MAX_SIDECAR_BYTES = 1024 * 1024;

/** A small text file that goes with a piece of media (a cue sheet, lyrics), read in whatever code page it was saved in. */
export function useTextFile(rootSlug: string, file: Pick<FileItem, "path" | "mtime" | "size"> | undefined) {
  // It is read whole, into memory. Something far larger than any cue sheet or lyrics is not one, whatever its name says.
  const item = file && file.size <= MAX_SIDECAR_BYTES ? file : undefined;
  return useQuery({
    queryKey: keys.fs.text(rootSlug, item?.path, item?.mtime),
    queryFn: async () => {
      const response = await fetch(previewUrl(rootSlug, item!.path), { credentials: "include" });
      if (!response.ok) throw new Error(`Request failed: ${response.status}`);
      return decodeSubtitle(await response.arrayBuffer(), "");
    },
    enabled: item !== undefined,
    retry: false,
    staleTime: 60_000
  });
}

export function useShares() {
  return useQuery({ queryKey: keys.shares(), queryFn: () => api<ShareLink[]>("/api/shares") });
}

export function usePermissions(rootId?: string, enabled = true) {
  return useQuery({
    queryKey: keys.permissions.forRoot(rootId),
    queryFn: () => api<PermissionRule[]>(`/api/permissions${rootId ? `?${new URLSearchParams({ rootId }).toString()}` : ""}`),
    enabled
  });
}

export function useTasks() {
  return useQuery({ queryKey: keys.tasks(), queryFn: async () => withSpeeds((await api<WireFileTask[]>("/api/tasks")).map(parseTask)), refetchInterval: 4000 });
}

export function useExternalApps() {
  return useQuery({ queryKey: keys.externalApps(), queryFn: () => api<ExternalApp[]>("/api/external-apps") });
}

/** The library icons that answer to a name. `available` is false when the server could reach no library. */
export function useIconSuggestions(name: string) {
  return useQuery({
    queryKey: keys.appIcons(name),
    queryFn: () => api<{ available: boolean; items: LibraryIcon[] }>(`/api/app-icons?${new URLSearchParams({ q: name }).toString()}`),
    enabled: name.length > 0,
    retry: false,
    staleTime: 5 * 60_000,
    // The suggestions for what was typed so far stay while the next ones are looked up.
    placeholderData: keepPreviousData
  });
}

/** Whether the service at an address lets itself be shown inside Kago. The server asks the service; this only says what it heard. */
export function useFrameProbe(url: string, enabled = true) {
  return useQuery({
    queryKey: keys.frameProbe(url),
    queryFn: () => api<{ verdict: FrameVerdict }>("/api/external-apps/probe", { method: "POST", body: JSON.stringify({ url }) }),
    enabled: enabled && /^https?:\/\/[^/]/i.test(url),
    retry: false,
    staleTime: 60_000
  });
}

export function useShelves() {
  return useQuery({ queryKey: keys.shelves(), queryFn: () => api<Shelf[]>("/api/shelves") });
}

export function useTrash(enabled = true) {
  return useQuery({ queryKey: keys.trash(), queryFn: () => api<TrashItem[]>("/api/trash"), enabled });
}

/**
 * The log newest first, a page at a time, narrowed as `scope` says. The rows already shown stay while a narrower or
 * wider scope is being read, so that changing a filter does not blank the list. Only a reader at the top of the log is
 * kept up to date: a page deep down is history, and re-reading every page above it would be a request for each.
 */
export function useAudit(scope: AuditScope, enabled = true) {
  return useInfiniteQuery({
    queryKey: keys.audit(scope),
    initialPageParam: "",
    queryFn: ({ pageParam }) => api<AuditLog[]>(`/api/audit?${auditParams(scope, Math.floor(Date.now() / 1000), pageParam || undefined)}`),
    getNextPageParam: (last) => (last.length < AUDIT_PAGE ? undefined : cursorOf(last[last.length - 1]!)),
    placeholderData: keepPreviousData,
    enabled,
    refetchInterval: (query) => (enabled && (query.state.data?.pages.length ?? 0) <= 3 ? 8000 : false)
  });
}

/** The rows of a run: a few at first, then more as asked, newest first. Each page continues after the last row of the one before. */
export function useAuditRun(runId: string, total: number, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: keys.auditRun(runId),
    initialPageParam: { before: "", limit: MEMBERS_FIRST },
    queryFn: ({ pageParam }) => api<AuditLog[]>(`/api/audit/runs/${runId}?${new URLSearchParams({ limit: String(pageParam.limit), ...(pageParam.before ? { before: pageParam.before } : {}) })}`),
    getNextPageParam: (last, pages) => (pages.reduce((sum, page) => sum + page.length, 0) >= total || last.length === 0 ? undefined : { before: cursorOf(last[last.length - 1]!), limit: MEMBERS_MORE }),
    enabled,
    retry: false
  });
}

/**
 * The plugins' previewers, by the extension each opens. They change only when the server restarts, which also renames
 * the address each is served from; a frame that fails to load asks again.
 */
export function usePluginPreviewers() {
  return useQuery({
    queryKey: keys.plugins(),
    queryFn: () => api<{ previewers: PluginPreviewer[] }>("/api/plugins"),
    select: (data) => new Map(data.previewers.flatMap((previewer) => previewer.extensions.map((extension) => [extension, previewer] as const))),
    staleTime: Infinity
  });
}
