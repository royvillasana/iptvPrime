// Sustituto de @tauri-apps/api/core para probar la interfaz en un navegador normal (VITE_MOCK=1).
const now = Date.now();
const prog = (title: string, from: number, to: number, desc = "", category = "Deportes") =>
  ({ start: now + from * 60_000, stop: now + to * 60_000, title, subtitle: "", desc, category });
const SPORTS = ["Fútbol", "Fútbol", "Básquet", "Motor", "Tenis", "Fútbol"];
const TITLES = [
  (i: number) => `Jornada ${i}: Equipo ${i} - Equipo ${i + 1} · LALIGA`, (i: number) => `Champions League: Equipo ${i} vs Equipo ${i + 2}`,
  (i: number) => `NBA: Lakers ${i} - Celtics`, () => "Fórmula 1: Gran Premio de Abu Dabi", () => "ATP Finals: Final", (i: number) => `Premier League: Arsenal - Chelsea (${i})`,
];
const channels = Array.from({ length: 40 }, (_, i) => ({
  key: i, name: `|ES| Canal ${i + 1} ${i % 2 ? "FHD" : "HD"}`, group: i % 3 ? "ES - FUTBOL" : "ES - DEPORTES", logo: "", url: `http://ejemplo.local/live/u/p/${i}.ts`, hasEpg: i % 7 !== 0, sport: SPORTS[i % 6],
  now: i % 7 ? prog(TITLES[i % 6](i), -30, 60, "Descripción del partido en curso con bastante texto para probar el recorte de líneas.") : null,
  next: prog(i % 4 ? `Próximo: Equipo ${i + 5} - Equipo ${i + 9} · LALIGA` : "Programa siguiente", 60 + i * 7, 180 + i * 7),
}));
const lists = [{ id: "favoritos", name: "Favoritos", items: [{ kind: "live", id: channels[3].url, name: channels[3].name, icon: "", ext: "" }, { kind: "movie", id: "4", name: "Película 4 (2023)", icon: "", ext: "mp4" }] as unknown[] }];
let hist: Record<string, unknown>[] = [
  { kind: "movie", id: "movie:http://ejemplo.local/movie/u/p/7.mp4", name: "Película 7", subtitle: "2023 · Acción", poster: "", updated: now - 3600_000, position: 2400, duration: 6000, plays: 0, seconds: 0, key: 0,
    play: { kind: "vod", url: "http://ejemplo.local/movie/u/p/7.mp4", title: "Película 7", subtitle: "2023 · Acción", poster: "", plot: "Trama", sub: { kind: "movie", tmdbId: "107" } } },
  { kind: "series", id: "series:Serie 2", name: "Serie 2", subtitle: "T1E1 · Piloto", poster: "", updated: now - 7200_000, position: 900, duration: 2700, plays: 0, seconds: 0, key: 0,
    play: { kind: "vod", url: "http://ejemplo.local/series/u/p/1.mkv", title: "Serie 2 · T1E1", subtitle: "Piloto", poster: "", plot: "Trama", sub: { kind: "series", tmdbId: "", season: 1, episode: 1 } } },
  { kind: "live", id: channels[1].url, name: channels[1].name, subtitle: channels[1].group, poster: "", updated: now - 1000, position: 0, duration: 0, plays: 12, seconds: 36000, key: 1, play: null },
  { kind: "live", id: channels[8].url, name: channels[8].name, subtitle: channels[8].group, poster: "", updated: now - 2000, position: 0, duration: 0, plays: 5, seconds: 9000, key: 8, play: null },
];
type Args = Record<string, unknown>;
let mockReminders: { id: string }[] = [];
const handlers: Record<string, (a: Args) => unknown> = {
  open_platform: (a: Args) => { if (a.path) window.open((a.name === "netflix" ? "https://www.netflix.com" : "https://www.disneyplus.com") + a.path, "_blank"); },
  platform_hide: () => undefined,
  channel_frame: () => "https://picsum.photos/seed/frame/1280/720",
  sportsdb_team: () => ({ teams: [{ strTeam: "Equipo", strSport: "Soccer", strFanart1: "https://picsum.photos/seed/fanart/1280/720" }] }),
  reminders_list: () => mockReminders,
  reminders_set: (a: Args) => { const it = a.item as { id: string }; mockReminders = [...mockReminders.filter((r) => r.id !== it.id), it]; return mockReminders; },
  reminders_remove: (a: Args) => { mockReminders = mockReminders.filter((r) => r.id !== a.id); return mockReminders; },
  platforms_list: () => ({
    netflix: [
      { title: "Berlín", path: "/watch/81569436", image: "https://picsum.photos/seed/berlin/640/360", progress: 42 },
      { title: "The Crown", path: "/watch/80025678", image: "https://picsum.photos/seed/crown/640/360", progress: 80 },
    ],
    disney: [{ title: "Andor", path: "/video/5d9a3e7e", image: "https://picsum.photos/seed/andor/640/360", progress: 15 }],
  }),
  get_status: () => ({ config: { m3uUrl: "http://x/get.php?username=u&password=p", epgUrl: "", refreshMinutes: 180, userAgent: "TiviMate/4.7.0", tmdbKey: "", osKey: "", osUser: "", osPass: "", subdlKey: "", pluto: true }, channels: 15296, vod: 24455, epgChannels: 1578, linked: 3062, lastUpdate: new Date().toISOString(), error: null, loading: false, ffmpeg: "/opt/homebrew/bin/ffmpeg", players: ["VLC"], port: 0 }),
  get_groups: () => [{ name: "ES - FUTBOL", count: 27 }, { name: "ES - DEPORTES", count: 13 }],
  get_facets_filtered: () => ({ lists: lists.map((l) => ({ id: l.id, name: l.name, count: l.items.length })), countries: [{ name: "España", count: 40 }], sports: [{ name: "Deportes", count: 40 }, { name: "Fútbol", count: 40 }], networks: [{ name: "Movistar+", count: 10, icon: "" }], groups: [{ name: "ES - FUTBOL", count: 27 }, { name: "ES - DEPORTES", count: 13 }] }),
  search_now: () => channels,
  search_later: () => channels.filter((c) => c.now).map((c) => ({ channel: c, programme: c.now, live: true })),
  categories_now: () => [{ name: "Deportes", count: 30 }, { name: "Fútbol", count: 20 }],
  get_grid: () => channels.map((c) => ({ key: c.key, name: c.name, group: c.group, logo: c.logo, url: c.url, hasEpg: c.hasEpg, programmes: c.now ? [c.now, c.next] : [] })),
  get_channel: (a) => ({ ...channels[Number(a.key)], schedule: [channels[Number(a.key)].now, channels[Number(a.key)].next].filter(Boolean) }),
  start_stream: (a) => ({ url: a.url, mode: "direct", audios: 0, subs: 0, extSubs: [], note: "" }),
  stop_stream: () => null,
  fav_lists: () => lists,
  fav_create: (a) => { lists.push({ id: "l" + Date.now(), name: String(a.name), items: [] }); return lists; },
  fav_rename: (a) => { const l = lists.find((x) => x.id === a.id); if (l) l.name = String(a.name); return lists; },
  fav_delete: (a) => { const i = lists.findIndex((x) => x.id === a.id); if (i > 0) lists.splice(i, 1); return lists; },
  fav_set: (a) => { const l = lists.find((x) => x.id === a.listId); if (l) { l.items = l.items.filter((i) => (i as { id: string }).id !== (a.item as { id: string }).id); if (a.on) l.items.push(a.item); } return lists; },
  history_list: () => hist,
  history_set: (a) => { const it = a.item as Record<string, unknown>; hist = [it, ...hist.filter((h) => !(h.kind === it.kind && h.id === it.id))]; return hist; },
  history_remove: (a) => { hist = hist.filter((h) => !(h.kind === a.kind && h.id === a.id)); return hist; },
  channel_by_url: (a) => channels.find((c) => c.url === a.url) ?? null,
  sports_events: () => {
    const seen = new Set<string>(); const out: unknown[] = [];
    for (const c of channels) for (const p of [c.now, c.next]) {
      if (!p || seen.has(p.title) || p.title === "Programa siguiente") continue;
      seen.add(p.title); out.push({ channel: c, programme: p, live: p.start <= now, others: 1 });
    }
    return out;
  },
  vod_categories: () => [{ category_id: "1", category_name: "ESPAÑA - Acción" }, { category_id: "2", category_name: "ENGLISH - Drama" }],
  vod_list: (a) => Array.from({ length: 60 }, (_, i) => a.kind === "series"
    ? { series_id: String(i), name: `Serie ${i} (2024)`, cover: "", rating: String(i % 10), category_id: i % 2 ? "1" : "2", genre: "Drama / Crime", cast: "Actor Uno, Actriz Dos", plot: "Trama de la serie.", tmdb_id: "", last_modified: String(i) }
    : { stream_id: String(i), name: `Película ${i % 30} (2023)`, stream_icon: "", rating: String(i % 10), category_id: i < 30 ? "1" : "2", container_extension: "mp4", tmdb_id: i % 7 ? String(100 + (i % 30)) : "", added: String(i), release_date: i % 5 ? `${1990 + ((i % 30) * 7) % 36}-0${1 + i % 9}-12` : "" }),
  vod_info: (a) => a.kind === "series"
    ? { info: { plot: "Trama", genre: "Drama", cast: "Actor Uno, Actriz Dos" }, episodes: { "1": [{ id: "1", episode_num: "1", title: "Serie - S01E01 - Piloto", container_extension: "mkv", season: "1", info: {} }] } }
    : { info: { plot: "Trama de la película", genre: "Acción / Drama", cast: "Actor Uno, Actriz Dos", director: "Director", releasedate: "2023-01-01", duration: "01:40:00" }, movie_data: {} },
  fetch_subs: () => ({ subs: [], note: "sin OpenSubtitles ni SubDL configurados en ⚙︎" }),
  vod_meta_progress: () => ({ done: 120, total: 300, running: true }),
  vod_url: (a) => `http://ejemplo.local/${a.kind}/u/p/${a.id}.${a.ext}`,
  person_photo: () => "",
  espn: (a) => {
    const path = String(a.path);
    const team = (n: string, ha: string) => ({ homeAway: ha, score: ha === "home" ? "2" : "1", team: { displayName: n, abbreviation: n.slice(0, 3).toUpperCase(), logo: `https://a.espncdn.com/i/teamlogos/soccer/500/${ha === "home" ? 83 : 86}.png` }, record: [{ summary: "5-3-2" }] });
    const comps = [team("Equipo 1", "home"), team("Equipo 2", "away")];
    if (path.endsWith("/scoreboard")) return { leagues: [{ name: "LaLiga", logos: [{ href: "https://a.espncdn.com/i/leaguelogos/soccer/500/15.png" }] }], events: [{ id: "1", date: new Date().toISOString(), status: { type: { state: "in" } }, competitions: [{ competitors: comps, status: { displayClock: "67'", type: { state: "in", detail: "67'" } } }] }] };
    if (path.endsWith("/summary")) {
      const roster = (names: string[], form: string) => ({ formation: form, roster: names.map((n, i) => ({ starter: i < 11, jersey: String(i + 1), formationPlace: String(i + 1), athlete: { displayName: n }, position: { abbreviation: i === 0 ? "G" : i < 5 ? "D" : i < 9 ? "M" : "F" }, subbedOut: i === 9, subbedIn: i === 11 })) });
      const n1 = Array.from({ length: 14 }, (_, i) => `Jugador A${i + 1}`), n2 = Array.from({ length: 14 }, (_, i) => `Jugador B${i + 1}`);
      return {
        header: { league: { name: "LaLiga" }, competitions: [{ status: { displayClock: "67'", type: { state: "in", detail: "67'" } }, competitors: comps }] },
        rosters: [{ team: { displayName: "Equipo 1" }, ...roster(n1, "4-4-2") }, { team: { displayName: "Equipo 2" }, ...roster(n2, "4-3-3") }],
        keyEvents: [
          { type: { text: "Goal" }, clock: { displayValue: "12'" }, team: { displayName: "Equipo 1" }, text: "Jugador A10 (Equipo 1) Goal", scoringPlay: true },
          { type: { text: "Yellow Card" }, clock: { displayValue: "33'" }, team: { displayName: "Equipo 2" }, text: "Jugador B6 (Equipo 2) Yellow Card", scoringPlay: false },
          { type: { text: "Goal" }, clock: { displayValue: "50'" }, team: { displayName: "Equipo 2" }, text: "Jugador B11 (Equipo 2) Goal", scoringPlay: true },
          { type: { text: "Substitution" }, clock: { displayValue: "60'" }, team: { displayName: "Equipo 1" }, text: "Jugador A12 (Equipo 1) Substitution", scoringPlay: false },
          { type: { text: "Goal" }, clock: { displayValue: "65'" }, team: { displayName: "Equipo 1" }, text: "Jugador A11 (Equipo 1) Goal", scoringPlay: true },
        ],
        standings: { header: "LaLiga", groups: [{ standings: { entries: ["Equipo 1", "Equipo 2", "Equipo 3"].map((t, i) => ({ team: t, logo: [{ href: "https://a.espncdn.com/i/teamlogos/soccer/500/83.png" }], stats: [{ name: "rank", displayValue: String(i + 1) }, { name: "gamesPlayed", displayValue: "10" }, { name: "wins", displayValue: String(7 - i) }, { name: "ties", displayValue: "1" }, { name: "losses", displayValue: String(2 + i) }, { name: "pointDifferential", displayValue: "+5" }, { name: "points", displayValue: String(22 - i * 3) }] })) } }] },
      };
    }
    return {};
  },
  open_external: () => null,
  reload: () => null,
  set_config: () => null,
};
export async function invoke<T>(cmd: string, args: Args = {}): Promise<T> {
  const h = handlers[cmd];
  if (!h) throw new Error(`mock: comando ${cmd} no simulado`);
  return h(args) as T;
}
