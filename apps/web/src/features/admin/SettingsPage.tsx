import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { keys } from "@/api/keys";
import { Columns3, KeyRound, LayoutGrid, List, Sparkles, ZapOff } from "lucide-react";
import { api } from "@/api/client";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/input";
import { KagoPasswordInput } from "@/components/kago/password-input";
import { firstDirection, sortColumns } from "@/features/files/FileList";
import { BASE_VIEW } from "@/features/files/folderView";
import { TagList } from "@/features/tags/TagEditor";
import { Card, Page, Row, RowList, SettingRow } from "@/components/kago/page";
import { KagoPreviewPicker } from "@/components/kago/preview-picker";
import { KagoSegmented } from "@/components/kago/segmented";
import { formatUnixDate } from "@/lib/format";
import { localeNames, setLocale, t } from "@/lib/i18n";
import { getLocalePref, getMotion, getTheme, getWindowControls, setMotion, setTheme, setWindowControls, type LocalePref, type MotionPref, type ThemePref, type WindowControlsPref } from "@/lib/prefs";
import { run } from "@/lib/run";
import { saveSettings, setWallpaper, useSettingsStore, wallpaperUrl } from "@/stores/settings";
import type { FolderView } from "@/types/kago";
import { DesktopPreview } from "./DesktopPreview";

const themes: Array<{ value: ThemePref; label: string }> = [
  { value: "system", label: t("Match system") },
  { value: "light", label: t("Light") },
  { value: "dark", label: t("Dark") }
];

const sides: Array<{ value: WindowControlsPref; label: string }> = [
  { value: "left", label: t("Left") },
  { value: "right", label: t("Right") }
];

const motions: Array<{ value: MotionPref; label: string; icon: React.ReactNode }> = [
  { value: "on", label: t("On"), icon: <Sparkles /> },
  { value: "off", label: t("Off"), icon: <ZapOff /> }
];

const viewModes: Array<{ value: FolderView["viewMode"]; label: string; icon: React.ReactNode }> = [
  { value: "list", label: t("List"), icon: <List /> },
  { value: "grid", label: t("Icons"), icon: <LayoutGrid /> },
  { value: "columns", label: t("Columns"), icon: <Columns3 /> }
];

const switches: Array<{ value: "on" | "off"; label: string; icon: React.ReactNode }> = [
  { value: "on", label: t("On"), icon: null },
  { value: "off", label: t("Off"), icon: null }
];

/** How Kago looks and shows folders for the person signed in. */
export function SettingsPage() {
  // Kept with the account, so a change made in another browser shows here as it arrives.
  const settings = useSettingsStore((state) => state.settings);
  // Held here too, so the pictures follow a press at once whatever else re-renders the page.
  const [theme, chooseTheme] = useState(getTheme);
  const [side, chooseSide] = useState(getWindowControls);
  // The window controls are shown in the theme Kago is in now, not split in two as the theme's own choice is.
  const shownTheme = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
  const motion = getMotion();
  const defaultView = { ...BASE_VIEW, ...settings.defaultView };

  return (
    <Page title={t("General")} description={t("How Kago looks and shows your folders.")}>
      <Card title={t("Appearance")}>
        <div className="flex flex-col gap-4">
          <SettingRow label={t("Language")} description={t("Changing it reloads the page.")}>
            <Select aria-label={t("Language")} className="w-40" value={getLocalePref()} onChange={(event) => setLocale(event.target.value as LocalePref)}>
              <option value="system">{t("Match system")}</option>
              {Object.entries(localeNames).map(([value, name]) => <option key={value} value={value} lang={value}>{name}</option>)}
            </Select>
          </SettingRow>
          <SettingRow label={t("Theme")} stacked>
            <KagoPreviewPicker
              label={t("Theme")}
              options={themes.map((item) => ({ ...item, preview: <DesktopPreview theme={item.value} side={side} /> }))}
              value={theme}
              onChange={(value) => {
                chooseTheme(value);
                setTheme(value);
              }}
            />
          </SettingRow>
          <SettingRow label={t("Window controls")} description={t("Which end of the title bar holds close, minimize and maximize.")} stacked>
            <KagoPreviewPicker
              label={t("Window controls position")}
              options={sides.map((item) => ({ ...item, preview: <DesktopPreview theme={shownTheme} side={item.value} accentControls /> }))}
              value={side}
              onChange={(value) => {
                chooseSide(value);
                setWindowControls(value);
              }}
            />
          </SettingRow>
          <SettingRow label={t("Desktop background")} description={t("Right-click a picture in any folder and choose “Set as desktop background”. Kago keeps its own copy.")}>
            <div className="flex items-center gap-2">
              {settings.wallpaper ? <img alt="" src={wallpaperUrl(settings.wallpaper)} className="h-(--kago-control-h) w-12 rounded-sm object-cover ring-1 ring-line" /> : null}
              {settings.wallpaper ? <Button variant="outline" onClick={() => void run(() => setWallpaper(null))}>{t("Remove")}</Button> : <span className="text-muted">{t("None set")}</span>}
            </div>
          </SettingRow>
          <SettingRow label={t("Animations")} description={t("Windows, menus and dialogs come and go at once when this is off.")}>
            <KagoSegmented
              label={t("Animations")}
              options={motions}
              value={motion}
              onChange={setMotion}
            />
          </SettingRow>
        </div>
      </Card>
      <Card title={t("Folders")} description={t("Each folder remembers the view you pick for it. These apply to the folders you have not picked one for.")}>
        <div className="flex flex-col gap-4">
          <SettingRow label={t("Default view")}>
            <KagoSegmented label={t("Default view")} options={viewModes} value={defaultView.viewMode} onChange={(viewMode) => void saveSettings({ defaultView: { viewMode } })} />
          </SettingRow>
          <SettingRow label={t("Default sort")}>
            <Select
              aria-label={t("Default sort")}
              className="w-40"
              value={defaultView.sortBy}
              onChange={(event) => {
                const sortBy = event.target.value as FolderView["sortBy"];
                void saveSettings({ defaultView: { sortBy, sortDirection: firstDirection(sortBy) } });
              }}
            >
              {sortColumns.map(({ sortBy, label }) => <option key={sortBy} value={sortBy}>{label}</option>)}
            </Select>
          </SettingRow>
          <SettingRow label={t("Icons for pictures and videos")} description={t("A folder that mostly holds pictures and videos opens as icons, until you pick a view for it.")}>
            <KagoSegmented label={t("Icons for pictures and videos")} options={switches} value={settings.smartView === false ? "off" : "on"} onChange={(value) => void saveSettings({ smartView: value === "on" })} />
          </SettingRow>
        </div>
      </Card>
      <TagList />
      <ArchivePasswords />
    </Page>
  );
}

type ArchivePassword = { id: string; note: string; createdAt: number };

/** The passwords tried on a locked archive before its own is asked for. What is saved is not shown again, so each goes by its note. */
function ArchivePasswords() {
  const queryClient = useQueryClient();
  const saved = useQuery({ queryKey: keys.archivePasswords(), queryFn: () => api<ArchivePassword[]>("/api/archive-passwords") });
  const [password, setPassword] = useState("");
  const [note, setNote] = useState("");
  const adopt = (list: ArchivePassword[]) => queryClient.setQueryData(keys.archivePasswords(), list);

  async function add(event: React.FormEvent) {
    event.preventDefault();
    if (!password) return;
    await run(async () => {
      adopt(await api<ArchivePassword[]>("/api/archive-passwords", { method: "POST", body: JSON.stringify({ password, note }) }));
      setPassword("");
      setNote("");
    }, t("Couldn’t save the password"));
  }

  return (
    <Card title={t("Archive passwords")} description={t("Tried on a locked archive before you are asked for its password. A saved password is not shown again.")}>
      <div className="flex flex-col gap-4">
        {saved.data?.length ? (
          <RowList bare>
            {saved.data.map((item) => (
              <Row key={item.id} icon={<KeyRound />} title={item.note || <span className="font-normal text-muted">{t("No note")}</span>} subtitle={t("Added {date}", { date: formatUnixDate(item.createdAt) })}>
                <Button variant="destructive" onClick={() => void run(async () => adopt(await api<ArchivePassword[]>(`/api/archive-passwords/${item.id}`, { method: "DELETE" })))}>{t("Remove")}</Button>
              </Row>
            ))}
          </RowList>
        ) : null}
        <form className="grid grid-cols-2 items-end gap-3" onSubmit={add}>
          <Field label={t("Password")}>
            <KagoPasswordInput autoComplete="off" value={password} onChange={(event) => setPassword(event.target.value)} />
          </Field>
          <Field label={t("Note")}>
            <Input autoComplete="off" maxLength={80} value={note} placeholder={t("What it is for")} onChange={(event) => setNote(event.target.value)} />
          </Field>
          <div className="col-span-2 flex justify-end"><Button type="submit" variant="default" disabled={!password}>{t("Add password")}</Button></div>
        </form>
      </div>
    </Card>
  );
}
