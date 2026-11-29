import { useCallback, useEffect, useRef, useState } from "react";
import Hls from "hls.js";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Logo } from "./Logo";
import { FavButton } from "./Favorites";
import { TrackMenu } from "./TrackMenu";
import { SecondPlayer } from "./SecondPlayer";
import { MatchTabs, Scoreboard, useMatch } from "./MatchPanel";
import { api, fmtTime, img, progress, type ChannelDetail, type ChannelView, type Filter, type PlayItem } from "@/lib/api";
import { history } from "@/lib/history";

/// "01:40:00" | "100 min" | "1h 40min" → segundos
export function parseDur(s: string): number {
  const hms = /(\d+):(\d{2}):(\d{2})/.exec(s);
  if (hms) return Number(hms[1]) * 3600 + Number(hms[2]) * 60 + Number(hms[3]);
  const h = /(\d+)\s*h/.exec(s), m = /(\d+)\s*min/.exec(s);
  if (h || m) return (h ? Number(h[1]) * 3600 : 0) + (m ? Number(m[1]) * 60 : 0);
  return 0;
}
import { ChevronLeft, ChevronRight, Copy, ExternalLink, Loader2, Maximize2, Minimize2, RefreshCw, Search, SquareSplitHorizontal, Volume2, VolumeX, X } from "lucide-react";

export function NowPanel({ item, onClose, onSelect, players, ffmpeg, filter, onlyEpg, second, onSecond, pickSecond, onPickSecond, onSwap }: {
  item: PlayItem | null; onClose: () => void; onSelect: (key: number) => void;
  players: string[]; ffmpeg: string | null; filter: Filter; onlyEpg: boolean;
  /// multivista: segundo canal en directo, modo "elegir" e intercambio con el principal
  second: number | null; onSecond: (key: number | null) => void; pickSecond: boolean; onPickSecond: (on: boolean) => void; onSwap: () => void;
}) {
  const channelKey = item?.kind === "live" ? (item.key ?? null) : null;
  const vodKey = item?.kind === "vod" ? item.url ?? null : null;
  const [detail, setDetail] = useState<ChannelDetail | null>(null);
  const [msg, setMsg] = useState("");
  const [tracks, setTracks] = useState<{ audios: number; subs: number } | null>(null);
  const [srcUrl, setSrcUrl] = useState("");   // fuente en reproducción (puede ser otra versión/idioma del mismo título)
  const [srcLang, setSrcLang] = useState("");  // idioma del audio de esa fuente ("es", "en"…)
  const [extSubs, setExtSubs] = useState<{ label: string; lang: string; url: string }[]>([]);  // subtítulos externos como <track>
  const [subsLoading, setSubsLoading] = useState(false);
  const [subsNote, setSubsNote] = useState("");
  const [subsSkip, setSubsSkip] = useState(0);        // nº de candidato de subtítulo externo en uso
  const [baseOffset, setBaseOffset] = useState(0);    // −inicio cuando ffmpeg arrancó a mitad (los <track> van en tiempo absoluto)
  const subsReq = useRef(0);
  const curHint = useRef<{ sub: NonNullable<PlayItem["sub"]>; lang: string } | null>(null);

  // buscar subtítulos externos sin bloquear el vídeo; `skip` prueba otro candidato (otro cronometraje)
  const loadSubs = useCallback(async (skip: number) => {
    const h = curHint.current; if (!h) return;
    const id = ++subsReq.current;
    setSubsLoading(true); setSubsNote("");
    try {
      const r = await api.fetchSubs({ ...h.sub, lang: h.lang }, skip);
      if (id !== subsReq.current) return;
      setExtSubs(r.subs); setSubsNote(r.subs.length ? "" : r.note || "sin subtítulos en español para este título");
    } catch (e) { if (id === subsReq.current) setSubsNote(String(e)); }
    finally { if (id === subsReq.current) setSubsLoading(false); }
  }, []);
  const otherSub = useCallback(() => { const n = subsSkip + 1; setSubsSkip(n); loadSubs(n); }, [subsSkip, loadSubs]);
  const itemRef = useRef<PlayItem | null>(null);
  itemRef.current = item;
  const [busy, setBusy] = useState(false);
  const [theater, setTheater] = useState(false);
  const [sidebar, setSidebar] = useState(true);
  // Tarjeta de información en modo cine: visible al cargar y al mover el ratón, se oculta sola como los controles.
  const [osd, setOsd] = useState(true);
  const osdTimer = useRef<number | undefined>(undefined);
  const pokeOsd = useCallback(() => {
    setOsd(true);
    window.clearTimeout(osdTimer.current);
    osdTimer.current = window.setTimeout(() => setOsd(false), 3000);
  }, []);
  const [tab, setTab] = useState("program");
  const [sq, setSq] = useState("");
  const [list, setList] = useState<ChannelView[]>([]);
  const [tick, setTick] = useState(0);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const triedFfmpeg = useRef(false);
  const current = useRef<string | null>(null);
  // multivista: qué panel suena (0 principal, 1 segundo); el otro va en silencio
  const [audioSlot, setAudioSlot] = useState<0 | 1>(0);
  const multi = second !== null;
  useEffect(() => { if (!multi) setAudioSlot(0); }, [multi]);
  useEffect(() => { const v = videoRef.current; if (v) v.muted = multi && audioSlot === 1; }, [multi, audioSlot]);

  const d = detail;
  const now = d?.now ?? null;
  const isLive = item?.kind === "live";
  const { match, state: matchState } = useMatch(d?.sport ?? "", isLive && now ? now.title : null);

  // ---- datos del canal (ahora / después), refrescados cada minuto ----
  useEffect(() => { const t = setInterval(() => setTick((x) => x + 1), 60_000); return () => clearInterval(t); }, []);
  useEffect(() => {
    if (item?.kind === "vod") {
      setDetail({ key: -1, name: item.title ?? "", group: item.subtitle ?? "", logo: item.poster ?? "", url: item.url ?? "", hasEpg: false, sport: "", now: null, next: null, schedule: [] });
      return;
    }
    if (channelKey === null) { setDetail(null); return; }
    let alive = true;
    api.channel(channelKey).then((d) => { if (alive) setDetail(d); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channelKey, vodKey, tick]);

  // al encontrar partido, abrir la cancha; al cambiar de canal, volver al programa
  useEffect(() => { setTab("program"); }, [channelKey, vodKey]);
  useEffect(() => { if (match) setTab((t) => (t === "program" || t === "channels" ? "pitch" : t)); }, [match]);

  // ---- reproducción ----
  const teardown = useCallback(() => {
    hlsRef.current?.destroy(); hlsRef.current = null;
    const v = videoRef.current;
    if (v) { v.pause(); v.removeAttribute("src"); v.load(); }
  }, []);

  const play = useCallback(async (url: string, forceFfmpeg: boolean, start = 0) => {
    const v = videoRef.current; if (!v) return;
    teardown(); setBusy(true); setSrcUrl(url);
    setMsg(forceFfmpeg ? "Convirtiendo el stream con ffmpeg…" : "Conectando…");
    // idioma de esta fuente y datos del título para buscar subtítulos en español fuera del archivo
    const it = itemRef.current;
    const lang = it?.alts?.find((a) => a.url === url)?.lang ?? it?.lang ?? "";
    setSrcLang(lang);
    const sub = it?.kind === "vod" && it.sub ? { ...it.sub, lang } : null;
    try {
      const info = await api.startStream(url, forceFfmpeg, start, sub);
      if (info.mode === "ffmpeg") triedFfmpeg.current = true;
      setTracks({ audios: info.audios, subs: info.subs });
      setBaseOffset(info.mode === "ffmpeg" ? -start : 0);
      // subtítulos externos: solo VOD con identificador; se cargan después, sin retrasar el arranque
      subsReq.current++; setExtSubs([]); setSubsNote(""); setSubsSkip(0);
      curHint.current = sub ? { sub, lang } : null;
      if (sub) loadSubs(0);
      // reproducción directa: saltar al punto pedido; con ffmpeg el stream ya empieza ahí
      if (start > 0 && info.mode === "direct") v.addEventListener("loadedmetadata", () => { v.currentTime = start; }, { once: true });
      if (v.canPlayType("application/vnd.apple.mpegurl")) {
        v.src = info.url;
      } else if (Hls.isSupported()) {
        const h = new Hls({ liveSyncDurationCount: 3 });
        hlsRef.current = h; h.loadSource(info.url); h.attachMedia(v);
        h.on(Hls.Events.ERROR, (_, data) => { if (data.fatal) onError(url); });
      }
      await v.play().catch(() => {});
      setMsg(info.mode === "ffmpeg" ? (it?.kind === "vod" ? "Vía ffmpeg" : "En directo vía ffmpeg") : (it?.kind === "vod" ? "Reproducción directa" : "En directo"));
    } catch (e) {
      setMsg(String(e));
    } finally {
      setBusy(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [teardown]);

  // cambiar a otra versión (idioma) del mismo título siguiendo donde se iba
  const switchSource = useCallback((url: string) => {
    const t = videoRef.current?.currentTime ?? 0;
    triedFfmpeg.current = false;
    play(url, false, t);
  }, [play]);

  function onError(url: string) {
    if (!triedFfmpeg.current && ffmpeg) { play(url, true); return; }
    setMsg(ffmpeg ? "El reproductor no pudo con este stream. Prueba Reintentar o ábrelo en VLC/IINA."
      : "Este formato no se reproduce sin ffmpeg (brew install ffmpeg). Ábrelo en VLC.");
  }

  // ---- historial: progreso de la película/episodio (cada 10 s y al salir) ----
  // Va antes del efecto de reproducción para que su limpieza lea la posición antes del teardown.
  const baseRef = useRef(0);
  baseRef.current = baseOffset;
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !item || item.kind !== "vod") return;
    const it = item;
    let last = 0;
    const save = () => {
      const pos = v.currentTime - baseRef.current;
      const dur = parseDur(it.info?.duration ?? "") || parseDur(it.subtitle ?? "") || (Number.isFinite(v.duration) && v.duration > 0 ? v.duration - baseRef.current : 0);
      if (pos > 5 && dur > 0) history.progress(it, pos, dur).catch(() => {});
    };
    const onTime = () => { if (Date.now() - last > 10_000) { last = Date.now(); save(); } };
    v.addEventListener("timeupdate", onTime);
    return () => { v.removeEventListener("timeupdate", onTime); save(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vodKey]);
  // ---- historial: canal abierto (+1) y tiempo visto cada 30 s ----
  const dKey = d?.key;
  useEffect(() => {
    if (!isLive || !d || dKey !== channelKey) return;
    const ch = { key: d.key, name: d.name, url: d.url, logo: d.logo, group: d.group };
    history.live(ch, 0, true).catch(() => {});
    const iv = setInterval(() => { const v = videoRef.current; if (v && !v.paused && !v.ended) history.live(ch, 30, false).catch(() => {}); }, 30_000);
    return () => clearInterval(iv);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLive, channelKey, dKey]);

  useEffect(() => {
    const id: string | null = item ? (item.kind === "vod" ? `vod:${item.url}` : `live:${item.key}`) : null;
    if (id === null) { teardown(); api.stopStream().catch(() => {}); current.current = null; return; }
    if (current.current === id) return;
    current.current = id;
    triedFfmpeg.current = false;
    if (item!.kind === "vod") { play(item!.url!, false, item!.resume ?? 0); return; }
    api.channel(item!.key!).then((c) => { if (current.current === id) play(c.url, false); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channelKey, vodKey, play, teardown]);

  // ---- modo cine: ventana a pantalla completa + barra lateral ----
  useEffect(() => { getCurrentWindow().setFullscreen(theater).catch(() => {}); }, [theater]);
  // El botón de pantalla completa nativo de WebKit no se puede ocultar (ni CSS ni controlsList): si el vídeo entra en
  // esa pantalla completa, se vuelve a modo inline al instante y se activa el modo cine de la app (con panel de canales).
  useEffect(() => {
    const v = videoRef.current; if (!v) return;
    type PM = HTMLVideoElement & { webkitPresentationMode?: string; webkitSetPresentationMode?: (m: string) => void };
    const onMode = () => {
      const pv = v as PM;
      if (pv.webkitPresentationMode === "fullscreen") { pv.webkitSetPresentationMode?.("inline"); setTheater(true); }
    };
    const onBegin = () => {
      const d = document as Document & { webkitExitFullscreen?: () => void };
      d.webkitExitFullscreen?.(); setTheater(true);
    };
    v.addEventListener("webkitpresentationmodechanged", onMode);
    v.addEventListener("webkitbeginfullscreen", onBegin);
    return () => { v.removeEventListener("webkitpresentationmodechanged", onMode); v.removeEventListener("webkitbeginfullscreen", onBegin); };
  }, [item]);
  useEffect(() => { if (theater) pokeOsd(); return () => window.clearTimeout(osdTimer.current); }, [theater, srcUrl, pokeOsd]);
  useEffect(() => {
    if (!theater) return;
    let alive = true;
    api.searchNow(sq, "channel", filter, onlyEpg, 600).then((r) => { if (alive) setList(r); });
    return () => { alive = false; };
  }, [theater, sq, filter, onlyEpg, tick, channelKey]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!theater) return;
      // con el vídeo en pantalla completa nativa (botón de WebKit), Esc solo sale de esa; el modo cine se queda
      const nativeFs = !!(document.fullscreenElement || (document as Document & { webkitFullscreenElement?: Element }).webkitFullscreenElement);
      if (e.key === "Escape" && !nativeFs) setTheater(false);
      if (e.key.toLowerCase() === "l" && !(e.target instanceof HTMLInputElement)) setSidebar((s) => !s);
      if ((e.key === "ArrowDown" || e.key === "ArrowUp") && list.length && !(e.target instanceof HTMLInputElement)) {
        e.preventDefault();
        const i = list.findIndex((c) => c.key === channelKey);
        const n = list[(i + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length];
        if (n) onSelect(n.key);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [theater, list, channelKey, onSelect]);

  if (!item) return null;

  // ---- cabecera: canal + estrella ----
  const header = (
    <div className="flex items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-3">
        {d && <Logo src={d.logo} size={40} />}
        <div className="min-w-0">
          <div className="truncate font-semibold">{d?.name ?? "Cargando…"}</div>
          <div className="truncate text-xs text-muted-foreground">{d?.group}</div>
        </div>
      </div>
      {d && isLive && <FavButton item={{ kind: "live", id: d.url, name: d.name, icon: d.logo, ext: "" }} />}
    </div>
  );

  // ---- pestaña Programa: ahora / después / acciones ----
  const program = (
    <div className="flex flex-col gap-2 p-3">
      {now ? (
        <div>
          <div className="text-[10px] font-bold tracking-wider text-emerald-400">EN VIVO</div>
          <div className="text-base font-medium leading-snug">{now.title}{now.category && <Badge variant="secondary" className="ml-2 align-middle">{now.category}</Badge>}</div>
          <div className="text-xs text-muted-foreground">{fmtTime(now.start)} – {fmtTime(now.stop)}</div>
          <div className="mt-1.5 h-[3px] overflow-hidden rounded bg-muted"><div className="h-full bg-emerald-500" style={{ width: `${progress(now)}%` }} /></div>
          {now.desc && <p className="mt-2 text-sm text-muted-foreground">{now.desc}</p>}
        </div>
      ) : item.kind === "vod" ? (item.plot ? <p className="text-sm text-muted-foreground">{item.plot}</p> : null)
        : d ? <div className="text-sm text-amber-500">{d.hasEpg ? "Sin programa en este momento" : "Este canal no tiene guía"}</div> : null}
      {d?.next && (
        <div className="rounded-md border p-2 text-sm">
          <div className="text-[10px] font-bold tracking-wider text-muted-foreground">DESPUÉS · {fmtTime(d.next.start)}</div>
          <div className="font-medium">{d.next.title}</div>
          {d.next.desc && <p className="line-clamp-2 text-xs text-muted-foreground">{d.next.desc}</p>}
        </div>
      )}
      {tracks && (tracks.audios > 1 || tracks.subs > 0 || (item.alts?.length ?? 0) > 1 || item.kind === "vod") && (
        <TrackMenu videoRef={videoRef} expect={{ audios: tracks.audios, subs: tracks.subs + extSubs.length }} alts={item.alts} currentUrl={srcUrl} onSwitch={switchSource}
          autoSub={srcLang && srcLang !== "es" ? "es" : null} autoAudio={srcLang || "es"} baseOffset={baseOffset} subsLoading={subsLoading} subsNote={subsNote}
          onOtherSub={item.kind === "vod" && item.sub ? otherSub : undefined} />
      )}
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        {players.map((p) => (
          <Button key={p} size="sm" variant="secondary" onClick={() => d && api.openExternal(d.url, p).then(() => setMsg(`Abriendo en ${p}…`))}><ExternalLink /> {p}</Button>
        ))}
        {ffmpeg && d && <Button size="sm" variant="outline" disabled={busy} onClick={() => play(srcUrl || d.url, true)}><RefreshCw /> Reintentar</Button>}
        <Button size="sm" variant="ghost" onClick={() => d && navigator.clipboard.writeText(srcUrl || d.url).then(() => setMsg("Enlace copiado"))}><Copy /> Copiar</Button>
        <span className="flex items-center gap-1 text-muted-foreground">{busy && <Loader2 className="size-3.5 animate-spin" />}{msg}</span>
      </div>
    </div>
  );

  // ---- pestaña Canales (pantalla completa) ----
  const channels = (
    <div className="flex h-full flex-col">
      <div className="relative p-2">
        <Search className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input value={sq} onChange={(e) => setSq(e.target.value)} className="pl-8" placeholder="Buscar canal… (↑ ↓ para cambiar)" />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {list.map((c) => (
          <div key={c.key} onClick={() => onSelect(c.key)}
            className={`flex cursor-pointer items-center gap-2 border-b px-3 py-2 hover:bg-accent ${c.key === channelKey ? "bg-accent" : ""}`}>
            <Logo src={c.logo} size={36} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">{c.name}</div>
              {c.now ? (
                <>
                  <div className="truncate text-xs"><span className="text-emerald-400">●</span> {c.now.title}</div>
                  <div className="mt-1 h-[2px] overflow-hidden rounded bg-muted"><div className="h-full bg-emerald-500" style={{ width: `${progress(c.now)}%` }} /></div>
                  {c.next && <div className="truncate text-[11px] text-muted-foreground">Después: {c.next.title} · {fmtTime(c.next.start)}</div>}
                </>
              ) : <div className="text-[11px] text-muted-foreground">{c.hasEpg ? "Sin programa ahora" : "Sin guía"}</div>}
            </div>
          </div>
        ))}
        {list.length === 0 && <div className="p-4 text-center text-sm text-muted-foreground">Sin canales.</div>}
      </div>
    </div>
  );

  const video = (
    <video ref={videoRef} controls controlsList="nofullscreen" playsInline muted={multi && audioSlot === 1} className={theater ? "h-full w-full bg-black" : "h-full max-h-full w-full rounded-lg bg-black object-contain"} onError={() => d && onError(srcUrl || d.url)}>
      {extSubs.map((t) => <track key={t.url} kind="subtitles" src={t.url} label={t.label} srcLang={t.lang} />)}
    </video>
  );

  // ---- multivista: botones del panel principal y segundo panel ----
  const canMulti = isLive && channelKey !== null;
  const multiButtons = canMulti && (multi ? (
    <Button size="icon" variant="secondary" onClick={() => setAudioSlot(0)} title={audioSlot === 0 ? "Audio activo en este canal" : "Oír este canal"}>{audioSlot === 0 ? <Volume2 /> : <VolumeX />}</Button>
  ) : (
    <Button size="icon" variant={pickSecond ? "default" : "secondary"} onClick={() => onPickSecond(!pickSecond)} title={pickSecond ? "Cancelar" : "Ver otro canal a la vez"}><SquareSplitHorizontal /></Button>
  ));
  const pickBanner = pickSecond && (
    <div className="pointer-events-none absolute inset-x-0 top-12 flex justify-center">
      <span className="rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground">Elige el segundo canal en la lista</span>
    </div>
  );
  const secondPanel = multi && second !== null && (
    <SecondPlayer key={second} channelKey={second} audio={audioSlot === 1} ffmpeg={ffmpeg} theater={theater}
      onAudio={() => setAudioSlot(1)} onSwap={() => { setAudioSlot((a) => (a === 0 ? 1 : 0)); onSwap(); }} onClose={() => onSecond(null)} />
  );

  // ---- modo cine con película/serie: ficha y títulos relacionados en vez de la lista de canales ----
  const vi = item?.kind === "vod" ? item.info : undefined;
  const vodInfo = vi && (
    <div className="space-y-3 p-3 text-sm">
      {vi.genres.length > 0 && <div className="flex flex-wrap gap-1">{vi.genres.map((g) => <Badge key={g} variant="secondary">{g}</Badge>)}</div>}
      {vi.plot && <p className="text-muted-foreground">{vi.plot}</p>}
      {vi.director && <div><span className="text-muted-foreground">Dirección:</span> {vi.director}</div>}
      {vi.cast.length > 0 && (
        <div>
          <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Reparto</div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-2">
            {vi.cast.slice(0, 12).map((c) => (
              <div key={c.name} className="flex min-w-0 items-center gap-2">
                {c.pic ? <img src={c.pic} alt="" className="size-9 shrink-0 rounded-full object-cover" /> : <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-muted-foreground">{c.name.split(" ").map((w) => w[0]).slice(0, 2).join("")}</div>}
                <div className="min-w-0"><div className="truncate text-xs">{c.name}</div>{c.role && <div className="truncate text-[10px] text-muted-foreground">{c.role}</div>}</div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
  const vodRelated = vi && (
    <div className="p-3">
      {vi.related.length === 0 ? <div className="text-center text-sm text-muted-foreground">Sin títulos relacionados.</div> : (
        <div className="grid grid-cols-3 gap-3">
          {vi.related.map((r) => (
            <div key={r.name + r.poster} className="group cursor-pointer" onClick={() => { setTheater(false); r.open(); }} title={r.name}>
              <div className="relative aspect-[2/3] overflow-hidden rounded-md bg-muted">
                {r.poster ? <img src={img(r.poster)} alt="" loading="lazy" className="h-full w-full object-cover transition-transform group-hover:scale-105" /> : null}
                {r.rating > 0 && <span className="absolute right-1 top-1 rounded bg-black/70 px-1 text-[10px]">★ {r.rating.toFixed(1)}</span>}
              </div>
              <div className="mt-1 truncate text-xs">{r.name}</div>
              {r.year && <div className="text-[10px] text-muted-foreground">{r.year}</div>}
            </div>
          ))}
        </div>
      )}
    </div>
  );

  if (theater) {
    return (
      <div className="fixed inset-0 z-50 flex bg-black">
        {/* el <video> principal queda siempre a la misma profundidad (raíz > div > div > video) para que React no lo vuelva a montar al cambiar de disposición */}
        <div className={`relative min-w-0 flex-1 ${multi ? "grid grid-cols-2 items-center bg-black" : ""}`} onMouseMove={pokeOsd} onMouseLeave={() => setOsd(false)}>
          <div className="relative h-full min-w-0">
            {video}
            {multi && multiButtons && <div className="absolute left-1/2 top-2 -translate-x-1/2 opacity-70 transition-opacity hover:opacity-100">{multiButtons}</div>}
          </div>
          {secondPanel}
          {pickBanner}
          {!sidebar && (
            <div className="absolute right-0 top-1/2 flex -translate-y-1/2 flex-col gap-1 rounded-l-md bg-black/50 p-1 opacity-60 transition-opacity hover:opacity-100">
              {!multi && multiButtons}
              <Button size="icon" variant="secondary" onClick={() => setSidebar(true)} title="Panel (L)"><ChevronLeft /></Button>
              <Button size="icon" variant="secondary" onClick={() => setTheater(false)} title="Salir (Esc)"><Minimize2 /></Button>
            </div>
          )}
          {(now || item.kind === "vod") && (
            <div className={"pointer-events-none absolute bottom-16 left-4 flex max-w-[60%] items-center gap-3 rounded-md bg-black/60 px-3 py-2 text-sm transition-opacity duration-300 " + (osd ? "opacity-100" : "opacity-0")}>
              {d && <Logo src={d.logo} size={44} />}
              <div className="min-w-0">
                <div className="truncate font-semibold">{d?.name}</div>
                <div className="truncate">{now ? <>{now.title} <span className="text-muted-foreground">· {fmtTime(now.start)} – {fmtTime(now.stop)}</span></> : item.subtitle}</div>
              </div>
            </div>
          )}
        </div>
        {sidebar && (
          <aside className="flex w-[420px] shrink-0 flex-col border-l bg-background">
            <div className="flex items-center justify-between gap-2 border-b px-3 py-1.5 text-xs text-muted-foreground">
              <span>Esc sale · L oculta el panel · ↑ ↓ cambian de canal</span>
              <div className="flex gap-1">
                {!multi && canMulti && <Button size="icon" variant={pickSecond ? "default" : "ghost"} onClick={() => onPickSecond(!pickSecond)} title={pickSecond ? "Cancelar" : "Ver otro canal a la vez"}><SquareSplitHorizontal /></Button>}
                <Button size="icon" variant="ghost" onClick={() => setSidebar(false)} title="Ocultar panel (L)"><ChevronRight /></Button>
                <Button size="icon" variant="ghost" onClick={() => setTheater(false)} title="Salir (Esc)"><Minimize2 /></Button>
              </div>
            </div>
            <div className="border-b p-3">{header}</div>
            {match && <div className="border-b"><Scoreboard m={match} /></div>}
            <MatchTabs m={match} state={matchState} fit="width" value={tab} onChange={setTab}
              before={[{ key: "program", label: "Programa", node: program, scroll: true }]}
              after={vi ? [{ key: "info", label: "Ficha", node: vodInfo, scroll: true }, { key: "related", label: "Relacionadas", node: vodRelated, scroll: true }]
                        : [{ key: "channels", label: "Canales", node: channels, scroll: false }]} />
          </aside>
        )}
      </div>
    );
  }

  return (
    <div className={`grid h-[48vh] gap-4 overflow-hidden border-b px-4 py-3 ${multi ? "grid-cols-[3fr_2fr]" : "grid-cols-2"}`}>
      {/* el vídeo ocupa exactamente la altura del panel (sin h-full tomaba su proporción 16:9 y desbordaba sobre la parrilla) */}
      <div className={`relative h-full min-h-0 ${multi ? "grid grid-cols-2 gap-2" : ""}`}>
        <div className="relative h-full min-h-0">
          {video}
          {pickBanner}
          <div className="absolute left-1/2 top-2 flex -translate-x-1/2 gap-1 opacity-70 transition-opacity hover:opacity-100">
            {multiButtons}
            <Button size="icon" variant="secondary" onClick={() => setTheater(true)} title="Pantalla completa"><Maximize2 /></Button>
            <Button size="icon" variant="secondary" onClick={onClose} title="Cerrar"><X /></Button>
          </div>
        </div>
        {secondPanel}
      </div>
      <div className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border">
        <div className="border-b px-3 py-2">{header}</div>
        {match && <div className="border-b"><Scoreboard m={match} compact /></div>}
        <MatchTabs m={match} state={matchState} fit="height" value={tab} onChange={setTab}
          before={[{ key: "program", label: "Programa", node: program, scroll: true }]} />
      </div>
    </div>
  );
}
