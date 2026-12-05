import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Skeleton } from "@/components/ui/skeleton";
import { ChannelCard, LaterCard } from "@/components/ChannelCard";
import { SettingsDialog } from "@/components/SettingsDialog";
import { NowPanel } from "@/components/NowPanel";
import { GridView } from "@/components/GridView";
import { FacetSidebar } from "@/components/FacetSidebar";
import { VodView } from "@/components/VodView";
import { Home } from "@/components/Home";
import { Logo } from "@/components/Logo";
import { api, fmtTime, setImgPort, EMPTY_FILTER, PLATFORM_ICONS, type ChannelView, type Config, type Filter, type GroupCount, type LaterItem, type PlayItem, type Reminder, type Status, type VodKind } from "@/lib/api";
import { Bell, Loader2, PanelLeft, Play, RefreshCw, Search, Settings, Tv, X } from "lucide-react";

type Mode = "home" | "grid" | "now" | "later" | "channel" | "movie" | "series" | "netflix" | "disney" | "crunchyroll";
const PLATFORM_MODES: Mode[] = ["netflix", "disney", "crunchyroll"];
const LIVE_MODES: Mode[] = ["grid", "now", "later", "channel"];

export default function App() {
  const [status, setStatus] = useState<Status | null>(null);
  const [cats, setCats] = useState<GroupCount[]>([]);
  const [q, setQ] = useState("");
  const [mode, setMode] = useState<Mode>("home");
  // ficha de película/serie pedida desde la portada
  const [vodOpen, setVodOpen] = useState<{ kind: VodKind; id: string } | null>(null);
  const [filter, setFilter] = useState<Filter>(EMPTY_FILTER);
  const [sidebar, setSidebar] = useState(true);
  const [onlyEpg, setOnlyEpg] = useState(true);
  const [nowItems, setNowItems] = useState<ChannelView[]>([]);
  const [laterItems, setLaterItems] = useState<LaterItem[]>([]);
  // en Ahora, si nada coincide en este momento, se muestran los programas que coinciden en las próximas 24 h
  const [laterFallback, setLaterFallback] = useState<LaterItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [cfgOpen, setCfgOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [playing, setPlaying] = useState<PlayItem | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const seq = useRef(0);
  const isLive = LIVE_MODES.includes(mode);
  const isPlatform = PLATFORM_MODES.includes(mode);
  const headerRef = useRef<HTMLElement>(null);
  const [platErr, setPlatErr] = useState("");
  // aviso de recordatorio dentro de la app (macOS no muestra el del sistema si la app está en primer plano)
  const [due, setDue] = useState<{ reminder: Reminder; body: string } | null>(null);
  useEffect(() => {
    const un = listen<{ reminder: Reminder; body: string }>("reminder-due", (e) => setDue(e.payload));
    return () => { un.then((f) => f()); };
  }, []);
  useEffect(() => { if (!due) return; const t = setTimeout(() => setDue(null), 90_000); return () => clearTimeout(t); }, [due]);
  const watchDue = () => { const r = due?.reminder; setDue(null); if (!r) return; api.channelByUrl(r.channelUrl).then((c) => { if (c) { setMode("home"); openLive(c.key); } }).catch(() => {}); };

  // Netflix / Disney+ como webview dentro de la ventana, justo debajo de la cabecera
  const showPlatform = useCallback((name: string, path?: string) => {
    const top = headerRef.current ? headerRef.current.getBoundingClientRect().bottom : 60;
    setPlatErr("");
    // la pestaña recién pulsada se queda con el foco del teclado: se suelta para que espacio y flechas vayan a la plataforma
    (document.activeElement as HTMLElement | null)?.blur?.();
    api.openPlatform(name, path, top).catch((e) => setPlatErr(String(e)));
  }, []);
  useEffect(() => {
    // si una tecla llega a la interfaz con una plataforma visible, se devuelve el foco a la plataforma
    if (!isPlatform) return;
    const onKey = () => { api.openPlatform(mode).catch(() => {}); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isPlatform, mode]);
  useEffect(() => {
    if (isPlatform) showPlatform(mode); else api.platformHide().catch(() => {});
  }, [mode, isPlatform, showPlatform]);
  useEffect(() => {
    // desde una ficha o la portada: cambia a la pestaña y abre la ruta pedida
    const onOpen = (e: Event) => { const d = (e as CustomEvent<{ name: string; path?: string }>).detail; setMode(d.name as Mode); showPlatform(d.name, d.path); };
    window.addEventListener("open-platform", onOpen);
    return () => window.removeEventListener("open-platform", onOpen);
  }, [showPlatform]);
  useEffect(() => {
    // si la cabecera cambia de alto, el webview se recoloca
    if (!isPlatform || !headerRef.current) return;
    const ro = new ResizeObserver(() => showPlatform(mode));
    ro.observe(headerRef.current);
    return () => ro.disconnect();
  }, [isPlatform, mode, showPlatform]);

  const refreshMeta = useCallback(async () => {
    const [s, c] = await Promise.all([api.status(), api.categoriesNow(filter)]);
    setImgPort(s.port); setStatus(s); setCats(c);
    if (!s.config.m3uUrl) setCfgOpen(true);
    return s;
  }, [filter]);

  const search = useCallback(async () => {
    if (mode === "grid" || !isLive) return;
    const id = ++seq.current;
    setSearching(true);
    try {
      if (mode === "later") {
        const r = await api.searchLater(q, filter);
        if (id === seq.current) setLaterItems(r);
      } else {
        const r = await api.searchNow(q, mode === "channel" ? "channel" : "now", filter, onlyEpg);
        if (id === seq.current) setNowItems(r);
        let later: LaterItem[] = [];
        if (mode === "now" && q.trim() && r.length < 4) later = await api.searchLater(q, filter).catch(() => []);
        if (id === seq.current) setLaterFallback(later.filter((it) => !it.live));
      }
    } finally {
      if (id === seq.current) setSearching(false);
    }
  }, [q, mode, filter, onlyEpg, isLive]);

  useEffect(() => { document.documentElement.classList.add("dark"); refreshMeta(); }, [refreshMeta]);
  useEffect(() => { const t = setTimeout(search, 150); return () => clearTimeout(t); }, [search]);
  useEffect(() => {
    const un = listen("guide-updated", () => { refreshMeta(); search(); setRefreshKey((k) => k + 1); });
    const iv = setInterval(() => { search(); api.categoriesNow(filter).then(setCats); }, 60_000);
    return () => { un.then((f) => f()); clearInterval(iv); };
  }, [refreshMeta, search, filter]);

  async function saveConfig(c: Config) {
    setSaving(true);
    try { await api.setConfig(c); setCfgOpen(false); }
    catch (e) { alert("No se pudo cargar: " + e); }
    finally { setSaving(false); await refreshMeta(); search(); setRefreshKey((k) => k + 1); }
  }
  async function reload() {
    setStatus((s) => s && { ...s, loading: true });
    try { await api.reload(); } catch { /* el error se muestra en el estado */ }
    await refreshMeta(); search(); setRefreshKey((k) => k + 1);
  }

  // multivista: segundo canal en directo y modo "elegir" (el siguiente canal que se abra va al segundo panel)
  const [second, setSecond] = useState<number | null>(null);
  const [pickSecond, setPickSecond] = useState(false);
  const openLive = (key: number) => {
    if (pickSecond && playing?.kind === "live" && key !== playing.key) { setSecond(key); setPickSecond(false); return; }
    setPickSecond(false);
    if (key === second) setSecond(null);
    setPlaying({ kind: "live", key });
  };
  const closePlayer = () => { setPlaying(null); setSecond(null); setPickSecond(false); };
  const swapSecond = () => {
    if (second === null || playing?.kind !== "live" || playing.key === undefined) return;
    const k = playing.key; setPlaying({ kind: "live", key: second }); setSecond(k);
  };
  const playVod = (it: PlayItem) => { setSecond(null); setPickSecond(false); setPlaying(it); };
  const items = mode === "later" ? laterItems : nowItems;
  const empty = !searching && items.length === 0;
  const activeFilters = Object.values(filter).filter(Boolean);

  return (
    <div className="flex h-screen flex-col bg-background text-foreground">
      <header ref={headerRef} className="sticky top-0 z-10 border-b bg-background/95 backdrop-blur">
        <div className="flex flex-wrap items-center gap-3 px-4 py-3">
          <div className="flex items-center gap-2 text-lg font-bold"><Tv className="size-5" /> Guía IPTV</div>
          <Tabs value={mode} onValueChange={(v) => setMode(v as Mode)}>
            <TabsList>
              <TabsTrigger value="home">Inicio</TabsTrigger>
              <TabsTrigger value="grid">Parrilla</TabsTrigger>
              <TabsTrigger value="now">Ahora</TabsTrigger>
              <TabsTrigger value="later">Próximas 24 h</TabsTrigger>
              <TabsTrigger value="channel">Canales</TabsTrigger>
              <TabsTrigger value="movie">Películas</TabsTrigger>
              <TabsTrigger value="series">Series</TabsTrigger>
              <TabsTrigger value="netflix" className="ml-1 gap-1.5 px-3"><img src={PLATFORM_ICONS.netflix} alt="" className="size-4 rounded-[3px]" />Netflix</TabsTrigger>
              <TabsTrigger value="disney" className="gap-1.5 px-3"><img src={PLATFORM_ICONS.disney} alt="" className="size-4 rounded-[3px]" />Disney+</TabsTrigger>
              <TabsTrigger value="crunchyroll" className="gap-1.5 px-3"><img src={PLATFORM_ICONS.crunchyroll} alt="" className="size-4 rounded-[3px]" />Crunchyroll</TabsTrigger>
            </TabsList>
          </Tabs>
          {isLive && (
            <>
              <div className="relative min-w-[260px] flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input value={q} onChange={(e) => setQ(e.target.value)} className="h-10 pl-9 text-base"
                  placeholder={mode === "channel" || mode === "grid" ? "Nombre del canal o grupo…" : "¿Qué quieres ver? fútbol, noticias, Simpson, película…"} />
              </div>
              <Button variant={sidebar ? "secondary" : "outline"} size="icon" onClick={() => setSidebar((s) => !s)} title="Filtros por tipo"><PanelLeft /></Button>
              {mode !== "later" && (
                <label className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Switch checked={onlyEpg} onCheckedChange={setOnlyEpg} /> Solo con guía
                </label>
              )}
            </>
          )}
          {!isLive && <div className="flex-1" />}
          <Button variant="outline" size="icon" onClick={reload} title="Volver a descargar lista y guía" disabled={status?.loading}>
            {status?.loading ? <Loader2 className="animate-spin" /> : <RefreshCw />}
          </Button>
          <Button variant="outline" size="icon" onClick={() => setCfgOpen(true)} title="Fuentes"><Settings /></Button>
        </div>
        {isLive && (activeFilters.length > 0 || (mode === "now" && cats.length > 0)) && (
          <div className="flex flex-wrap gap-1.5 px-4 pb-3">
            {activeFilters.map((f) => <Badge key={f} className="cursor-pointer" onClick={() => setFilter({ ...filter, ...Object.fromEntries(Object.entries(filter).filter(([, v]) => v === f).map(([k]) => [k, ""])) })}>{f} ✕</Badge>)}
            {mode === "now" && cats.map((c) => (
              <Badge key={c.name} variant={q.toLowerCase() === c.name.toLowerCase() ? "default" : "outline"} className="cursor-pointer"
                onClick={() => setQ(q.toLowerCase() === c.name.toLowerCase() ? "" : c.name)}>
                {c.name} <span className="opacity-60">{c.count}</span>
              </Badge>
            ))}
          </div>
        )}
      </header>

      {isPlatform && (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
          {platErr ? <span className="text-red-400">{platErr}</span> : <><Loader2 className="size-5 animate-spin" /> Cargando {mode === "netflix" ? "Netflix" : mode === "disney" ? "Disney+" : "Crunchyroll"}… (inicia sesión la primera vez)</>}
        </div>
      )}
      {!isPlatform && <div className="flex flex-wrap gap-4 px-4 py-1.5 text-xs text-muted-foreground">
        {status && status.config.m3uUrl ? (
          <>
            <span>{status.channels} canales en directo</span>
            <span>{status.linked} con guía ({status.epgChannels} en el EPG)</span>
            {status.vod > 0 && <span>{status.vod} películas y series</span>}
            {status.lastUpdate && <span>Actualizado {fmtTime(Date.parse(status.lastUpdate))}</span>}
            {status.loading && <span>Descargando lista y guía…</span>}
            {!status.ffmpeg && <span className="text-amber-500">ffmpeg no encontrado: solo se reproducen streams HLS y MP4 dentro de la app</span>}
          </>
        ) : <span>Configura tus fuentes con el botón ⚙︎ para empezar.</span>}
        {status?.error && <span className="text-red-400">Error: {status.error}</span>}
      </div>}

      {!isPlatform && <NowPanel item={playing} onClose={closePlayer} onSelect={openLive}
        second={playing?.kind === "live" ? second : null} onSecond={setSecond} pickSecond={pickSecond} onPickSecond={setPickSecond} onSwap={swapSecond}
        players={status?.players ?? []} ffmpeg={status?.ffmpeg ?? null} filter={filter} onlyEpg={onlyEpg} />}

      {!isPlatform && <div className="flex min-h-0 flex-1">
        {mode === "home" && <Home onLive={openLive} onResume={playVod} onOpenVod={(kind, id) => { setVodOpen({ kind, id }); setMode(kind); }} hasVod={(status?.vod ?? 0) > 0} playing={playing !== null} />}
        {isLive && sidebar && <FacetSidebar filter={filter} onChange={setFilter} refreshKey={refreshKey} />}
        {mode === "grid" && <div className="min-h-0 min-w-0 flex-1"><GridView q={q} filter={filter} onlyEpg={onlyEpg} onOpen={openLive} refreshKey={refreshKey} playingKey={playing?.kind === "live" ? playing.key ?? null : null} /></div>}
        {(mode === "now" || mode === "later" || mode === "channel") && (
          <main className="grid flex-1 content-start gap-3 overflow-y-auto px-4 pb-10 pt-3 [grid-template-columns:repeat(auto-fill,minmax(330px,1fr))] [grid-auto-rows:max-content]">
            {searching && items.length === 0 && Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-28" />)}
            {empty && (
              <div className="col-span-full py-20 text-center text-muted-foreground">
                {status?.loading ? "Cargando la guía…" : q ? `Nada coincide con «${q}»${mode === "now" ? (laterFallback.length ? " en este momento." : " ni ahora ni en las próximas 24 h.") : "."}` : "Sin canales que mostrar."}
              </div>
            )}
            {mode === "later"
              ? laterItems.map((it, i) => <LaterCard key={`${it.channel.key}-${it.programme.start}-${i}`} item={it} onOpen={openLive} />)
              : nowItems.map((v) => <ChannelCard key={v.key} v={v} onOpen={openLive} />)}
            {mode === "now" && laterFallback.length > 0 && (
              <>
                <div className="col-span-full pt-4 text-sm font-semibold text-muted-foreground">{nowItems.length === 0 ? "Ahora no, pero más tarde sí" : "Más tarde"}</div>
                {laterFallback.map((it, i) => <LaterCard key={`l-${it.channel.key}-${it.programme.start}-${i}`} item={it} onOpen={openLive} />)}
              </>
            )}
          </main>
        )}
        {(mode === "movie" || mode === "series") && <VodView key={mode} kind={mode} onPlay={playVod} tmdb={!!status?.config.tmdbKey}
          openId={vodOpen?.kind === mode ? vodOpen.id : undefined} onOpened={() => setVodOpen(null)} />}
      </div>}

      {due && (
        <div className="fixed right-4 top-20 z-[60] w-[380px] rounded-lg border border-sky-500/50 bg-background/95 p-3 shadow-xl backdrop-blur">
          <div className="flex items-start gap-3">
            {due.reminder.logo ? <Logo src={due.reminder.logo} size={44} /> : <Bell className="mt-0.5 size-5 shrink-0 text-sky-300" />}
            <div className="min-w-0 flex-1">
              <div className="text-[10px] font-bold uppercase tracking-wider text-sky-300">Recordatorio</div>
              <div className="truncate font-semibold" title={due.reminder.title}>{due.reminder.title}</div>
              <div className="text-xs text-muted-foreground">{due.body}</div>
              <div className="mt-2 flex gap-2">
                <Button size="sm" onClick={watchDue}><Play /> Ver ahora</Button>
                <Button size="sm" variant="ghost" onClick={() => setDue(null)}>Cerrar</Button>
              </div>
            </div>
            <button type="button" onClick={() => setDue(null)} className="rounded p-1 text-muted-foreground hover:bg-accent" title="Cerrar"><X className="size-4" /></button>
          </div>
        </div>
      )}
      {status && (
        <SettingsDialog open={cfgOpen} onOpenChange={setCfgOpen} config={status.config} onSave={saveConfig} saving={saving} />
      )}
    </div>
  );
}
