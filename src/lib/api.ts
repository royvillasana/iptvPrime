import netflixIcon from "@/assets/netflix.png";
import disneyIcon from "@/assets/disney.png";
import crunchyrollIcon from "@/assets/crunchyroll.png";
import { invoke } from "@tauri-apps/api/core";

export interface Config {
  m3uUrl: string; epgUrl: string; refreshMinutes: number; userAgent: string; tmdbKey: string;
  osKey: string; osUser: string; osPass: string; subdlKey: string;
  /// catálogo gratuito de Pluto TV sumado a películas y series
  pluto: boolean;
}
export interface Filter { group: string; country: string; sport: string; network: string; list: string }
export const EMPTY_FILTER: Filter = { group: "", country: "", sport: "", network: "", list: "" };
export interface FavItem { kind: "live" | "movie" | "series"; id: string; name: string; icon: string; ext: string }
export interface FavList { id: string; name: string; items: FavItem[] }
export interface ListCount { id: string; name: string; count: number }
export interface Facets { lists: ListCount[]; countries: GroupCount[]; sports: GroupCount[]; networks: GroupCount[]; groups: GroupCount[] }
export type VodKind = "movie" | "series";
export interface PlayItem {
  kind: "live" | "vod";
  key?: number;            // canal en directo
  url?: string;            // película o episodio
  title?: string; subtitle?: string; poster?: string; plot?: string;
  /// versiones del mismo título en otros idiomas (la actual incluida): se ofrecen como pistas de audio
  alts?: AltSource[];
  /// idioma del audio de la fuente inicial ("es", "en"…) y datos para buscar subtítulos externos
  lang?: string;
  sub?: SubHint;
  /// ficha para el panel lateral del modo cine (películas y series)
  info?: VodInfo;
  /// segundo desde el que reanudar (seguir viendo)
  resume?: number;
}
/// Entrada del historial: vod con posición para reanudar, o canal en directo con veces y tiempo visto.
export interface HistItem {
  kind: "live" | "movie" | "series"; id: string; name: string; subtitle: string; poster: string; updated: number;
  position: number; duration: number; plays: number; seconds: number; key: number; play: PlayItem | null;
}
export interface SportEvent { channel: ChannelView; programme: Programme; live: boolean; others: number }
export interface RelatedItem { name: string; poster: string; year: string; rating: number; open: () => void }
/// Título a medias en Netflix / Disney+ (leído de su web en la ventana de la app)
export interface PlatItem { title: string; path: string; image: string; progress: number }
export const PLATFORM_NAMES: Record<string, string> = { netflix: "Netflix", disney: "Disney+", crunchyroll: "Crunchyroll", prime: "Prime Video", max: "Max" };
/// iconos oficiales (los favicons de cada web), para pestañas, botones y tarjetas
export const PLATFORM_ICONS: Record<string, string> = { netflix: netflixIcon, disney: disneyIcon, crunchyroll: crunchyrollIcon };
/// ruta de búsqueda de un título dentro de cada plataforma
export const platformSearch = (name: string, title: string) => {
  const q = encodeURIComponent(title.replace(/\s*\(\d{4}\)\s*$/, "").trim());
  return name === "disney" ? `/search?q=${q}` : name === "prime" ? `/search/ref=atv_nb_sr?phrase=${q}` : `/search?q=${q}`;
};
/// Recordatorio de un programa futuro (aviso nativo 5 min antes)
export interface Reminder { id: string; channelUrl: string; channelName: string; logo: string; title: string; start: number; stop: number; notified: boolean }
export interface VodInfo { plot: string; director: string; genres: string[]; cast: { name: string; role: string; pic: string }[]; related: RelatedItem[]; year: string; duration: string; rating: number }
export interface AltSource { label: string; lang: string; url: string }
export interface SubHint { kind: VodKind; tmdbId: string; season?: number; episode?: number; lang?: string }
export interface Programme { start: number; stop: number; title: string; subtitle: string; desc: string; category: string }
export interface ChannelView {
  key: number; name: string; group: string; logo: string; url: string; hasEpg: boolean; sport: string;
  now: Programme | null; next: Programme | null;
}
export interface ChannelDetail extends ChannelView { schedule: Programme[] }
export interface LaterItem { channel: ChannelView; programme: Programme; live: boolean }
export interface GroupCount { name: string; count: number; icon?: string }
export interface Status {
  config: Config; channels: number; vod: number; epgChannels: number; linked: number;
  lastUpdate: string | null; error: string | null; loading: boolean; ffmpeg: string | null; players: string[]; port: number;
}
export interface GridRow { key: number; name: string; group: string; logo: string; url: string; hasEpg: boolean; programmes: Programme[] }
export interface StreamInfo { url: string; mode: "direct" | "ffmpeg"; audios: number; subs: number; extSubs: { label: string; lang: string; url: string }[]; note: string }

export const api = {
  status: () => invoke<Status>("get_status"),
  setConfig: (config: Config) => invoke<void>("set_config", { config }),
  reload: () => invoke<void>("reload"),
  groups: () => invoke<GroupCount[]>("get_groups"),
  facets: (filter: Filter) => invoke<Facets>("get_facets_filtered", { filter }),
  searchNow: (q: string, mode: "now" | "channel", filter: Filter, onlyEpg: boolean, limit = 400) =>
    invoke<ChannelView[]>("search_now", { q, mode, filter, onlyEpg, limit }),
  searchLater: (q: string, filter: Filter, hours = 24, limit = 400) =>
    invoke<LaterItem[]>("search_later", { q, filter, hours, limit }),
  channel: (key: number) => invoke<ChannelDetail>("get_channel", { key }),
  grid: (q: string, filter: Filter, onlyEpg: boolean, from: number, to: number) =>
    invoke<GridRow[]>("get_grid", { q, filter, onlyEpg, from, to }),
  categoriesNow: (filter: Filter) => invoke<GroupCount[]>("categories_now", { filter }),
  vodCategories: (kind: VodKind) => invoke<{ category_id: string; category_name: string }[]>("vod_categories", { kind }),
  vodList: (kind: VodKind) => invoke<Record<string, unknown>[]>("vod_list", { kind }),
  vodMetaProgress: () => invoke<{ done: number; total: number; running: boolean }>("vod_meta_progress"),
  fetchSubs: (sub: SubHint, skip = 0) => invoke<{ subs: { label: string; lang: string; url: string }[]; note: string }>("fetch_subs", { sub, skip }),
  vodInfo: (kind: VodKind, id: string) => invoke<Record<string, unknown>>("vod_info", { kind, id }),
  vodUrl: (kind: VodKind, id: string, ext: string) => invoke<string>("vod_url", { kind, id, ext }),
  /// ventana WebKit dedicada con Netflix, Disney+… ("netflix" | "disney" | "prime" | "max"); `path` abre una ruta concreta
  openPlatform: (name: string, path?: string, top?: number) => invoke<void>("open_platform", { name, path: path ?? null, top: top ?? null }),
  /// oculta la plataforma visible (al cambiar de pestaña); la página sigue viva
  platformHide: () => invoke<void>("platform_hide"),
  /// pide a la app que muestre una plataforma (desde una ficha o la portada); App.tsx escucha este evento
  showPlatform: (name: string, path?: string) => { window.dispatchEvent(new CustomEvent("open-platform", { detail: { name, path } })); },
  /// "Seguir viendo" leído de las ventanas de las plataformas, por plataforma
  platformsList: () => invoke<Record<string, PlatItem[]>>("platforms_list"),
  /// fotograma actual de un canal en directo (URL local, caché 3 min) para fondos
  channelFrame: (key: number) => invoke<string>("channel_frame", { key }),
  /// ficha de equipo en TheSportsDB (imágenes de fondo)
  sportsdbTeam: (name: string) => invoke<Record<string, unknown>>("sportsdb_team", { name }),
  remindersList: () => invoke<Reminder[]>("reminders_list"),
  remindersSet: (item: Reminder) => invoke<Reminder[]>("reminders_set", { item }),
  remindersRemove: (id: string) => invoke<Reminder[]>("reminders_remove", { id }),
  favLists: () => invoke<FavList[]>("fav_lists"),
  favCreate: (name: string) => invoke<FavList[]>("fav_create", { name }),
  favRename: (id: string, name: string) => invoke<FavList[]>("fav_rename", { id, name }),
  favDelete: (id: string) => invoke<FavList[]>("fav_delete", { id }),
  favSet: (listId: string, item: FavItem, on: boolean) => invoke<FavList[]>("fav_set", { listId, item, on }),
  historyList: () => invoke<HistItem[]>("history_list"),
  historySet: (item: HistItem) => invoke<HistItem[]>("history_set", { item }),
  historyRemove: (kind: string, id: string) => invoke<HistItem[]>("history_remove", { kind, id }),
  channelByUrl: (url: string) => invoke<ChannelView | null>("channel_by_url", { url }),
  sportsEvents: (hours = 24, limit = 40) => invoke<SportEvent[]>("sports_events", { hours, limit }),
  espn: (host: "site" | "web", path: string, query = "") => invoke<Record<string, unknown>>("espn", { host, path, query }),
  personPhoto: (name: string) => invoke<string>("person_photo", { name }),
  tmdb: (path: string, query = "") => invoke<Record<string, unknown>>("tmdb", { path, query }),
  /// `slot`: 0 reproductor principal, 1 segundo canal (multivista); cada ranura tiene su propio ffmpeg
  startStream: (url: string, forceFfmpeg = false, start = 0, sub: SubHint | null = null, slot = 0) => invoke<StreamInfo>("start_stream", { url, forceFfmpeg, start, sub, slot }),
  stopStream: (slot: number | null = null) => invoke<void>("stop_stream", { slot }),
  openExternal: (url: string, appName: string) => invoke<void>("open_external", { url, appName }),
};

export const fmtTime = (ms: number) => new Date(ms).toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" });
export const fmtDay = (ms: number) => {
  const d = new Date(ms), t = new Date();
  if (d.toDateString() === t.toDateString()) return "Hoy";
  const tm = new Date(t); tm.setDate(t.getDate() + 1);
  if (d.toDateString() === tm.toDateString()) return "Mañana";
  return d.toLocaleDateString("es", { weekday: "short", day: "numeric" });
};
export const progress = (p: Programme | null) =>
  !p || !p.stop ? 0 : Math.min(100, Math.max(0, ((Date.now() - p.start) / (p.stop - p.start)) * 100));

// ---- imágenes: las http:// del proveedor pasan por el backend (User-Agent correcto + caché en disco) ----
let imgPort = 0;
export const setImgPort = (p: number) => { imgPort = p; };
const hex = (s: string) => Array.from(new TextEncoder().encode(s), (b) => b.toString(16).padStart(2, "0")).join("");
export const img = (src: string) => (src && imgPort && (src.startsWith("http://") || src.startsWith("https://")) && !src.startsWith("http://127.0.0.1") ? `http://127.0.0.1:${imgPort}/img/${hex(src)}` : src);
