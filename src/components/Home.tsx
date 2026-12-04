// Portada estilo Netflix: hero con los eventos deportivos de la guía (en directo y por venir), seguir viendo,
// canales más vistos, favoritos y películas/series por género.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Logo } from "./Logo";
import { Poster, groupVersions, normalize, splitList, str, type Item } from "./VodView";
import { api, fmtDay, fmtTime, img, progress, PLATFORM_ICONS, PLATFORM_NAMES, type ChannelView, type FavItem, type HistItem, type PlatItem, type PlayItem, type Reminder, type SportEvent, type VodKind } from "@/lib/api";
import { findEvent, teamFanart, type EventInfo } from "@/lib/sports";
import { history, useHistory } from "@/lib/history";
import { reminders, useReminders } from "@/lib/reminders";
import { liveCallout, calloutClass } from "@/lib/callouts";
import { RemindButton } from "./RemindButton";
import { useFavs } from "@/lib/favs";
import { sportIcon } from "@/lib/icons";
import { Bell, ChevronLeft, ChevronRight, Film, Play, Radio, Star, Tv, X } from "lucide-react";

// ---------- datos compartidos (se piden una vez por sesión; la portada se monta cada vez que se entra) ----------
const vodCache: Partial<Record<VodKind, { at: number; items: Item[] }>> = {};
/// capturas del canal para el fondo del hero (por canal, 3 min)
const frameCache = new Map<number, { url: string; at: number }>();
async function loadVod(kind: VodKind): Promise<Item[]> {
  const c = vodCache[kind];
  if (c && Date.now() - c.at < 10 * 60_000) return c.items;
  const [cats, list] = await Promise.all([api.vodCategories(kind), api.vodList(kind)]);
  const name = (id: string) => cats.find((x) => str(x.category_id) === id)?.category_name ?? "";
  const items = groupVersions((list as Record<string, unknown>[]).map((r) => normalize(kind, r)), (id) => str(name(id)));
  vodCache[kind] = { at: Date.now(), items };
  return items;
}
// partido de ESPN por título de programa (escudos y marcador del hero)
const infoCache = new Map<string, { at: number; info: EventInfo | null }>();
async function enrich(ev: SportEvent): Promise<EventInfo | null> {
  const key = ev.programme.title;
  const c = infoCache.get(key);
  if (c && Date.now() - c.at < (ev.live ? 60_000 : 15 * 60_000)) return c.info;
  const info = await findEvent(ev.channel.sport, ev.programme.title).catch(() => null);
  infoCache.set(key, { at: Date.now(), info });
  return info;
}

const ACCENT: Record<string, string> = {
  "Fútbol": "from-emerald-900/70", "Básquet": "from-orange-900/70", "Motor": "from-red-900/70", "Tenis": "from-lime-900/70",
  "Béisbol": "from-sky-900/70", "Fútbol americano": "from-indigo-900/70", "Combate": "from-rose-900/70", "Hockey": "from-cyan-900/70",
};
const fmtLeft = (s: number) => (s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : `${Math.round(s / 60)} min`);
const fmtHours = (s: number) => (s >= 3600 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 60)} min`);

// ---------- fila horizontal con flechas ----------
function Row({ title, children, hint }: { title: ReactNode; children: ReactNode; hint?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const by = (dir: number) => ref.current?.scrollBy({ left: dir * ref.current.clientWidth * 0.8, behavior: "smooth" });
  return (
    <section className="group/row relative">
      <div className="mb-2 flex items-baseline gap-3 px-6">
        <h2 className="text-lg font-semibold">{title}</h2>
        {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
      </div>
      <div ref={ref} className="flex gap-3 overflow-x-auto px-6 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">{children}</div>
      <button type="button" onClick={() => by(-1)} aria-label="Anterior" className="absolute left-0 top-8 bottom-2 flex w-8 items-center justify-center bg-gradient-to-r from-background to-transparent opacity-0 transition-opacity group-hover/row:opacity-100"><ChevronLeft /></button>
      <button type="button" onClick={() => by(1)} aria-label="Siguiente" className="absolute right-0 top-8 bottom-2 flex w-8 items-center justify-center bg-gradient-to-l from-background to-transparent opacity-0 transition-opacity group-hover/row:opacity-100"><ChevronRight /></button>
    </section>
  );
}

// ---------- tarjetas ----------
function ContinueCard({ h, onPlay, onRemove }: { h: HistItem; onPlay: () => void; onRemove: () => void }) {
  const pct = h.duration > 0 ? Math.min(100, (h.position / h.duration) * 100) : 0;
  return (
    <div className="group relative w-[260px] shrink-0 cursor-pointer" onClick={onPlay}>
      <div className="relative aspect-video overflow-hidden rounded-lg bg-zinc-900">
        {h.poster ? <img src={img(h.poster)} alt="" loading="lazy" className="h-full w-full object-cover transition-transform group-hover:scale-105" /> : <div className="flex h-full items-center justify-center text-muted-foreground"><Film className="size-8" /></div>}
        <div className="absolute inset-0 flex items-center justify-center bg-black/30 opacity-0 transition-opacity group-hover:opacity-100"><span className="flex size-12 items-center justify-center rounded-full bg-white/90 text-black"><Play className="ml-0.5 size-6 fill-current" /></span></div>
        <div className="absolute inset-x-0 bottom-0 h-1 bg-white/20"><div className="h-full bg-red-600" style={{ width: `${pct}%` }} /></div>
        <button type="button" onClick={(e) => { e.stopPropagation(); onRemove(); }} title="Quitar de seguir viendo" className="absolute right-1 top-1 rounded-full bg-black/60 p-1 opacity-0 transition-opacity hover:bg-black/90 group-hover:opacity-100"><X className="size-3.5" /></button>
      </div>
      <div className="mt-1 truncate text-sm font-medium" title={h.name}>{h.name}</div>
      <div className="truncate text-xs text-muted-foreground">{h.subtitle ? `${h.subtitle} · ` : ""}quedan {fmtLeft(Math.max(0, h.duration - h.position))}</div>
    </div>
  );
}

/// Título a medias en Netflix / Disney+: al pulsar se abre en la ventana de esa plataforma, en el mismo punto.
function PlatformCard({ p, it }: { p: string; it: PlatItem }) {
  return (
    <div className="group relative w-[260px] shrink-0 cursor-pointer" onClick={() => api.showPlatform(p, it.path)} title={`Seguir viendo en ${PLATFORM_NAMES[p] ?? p}`}>
      <div className="relative aspect-video overflow-hidden rounded-lg bg-zinc-900">
        {it.image ? <img src={it.image} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-full w-full object-cover transition-transform group-hover:scale-105" /> : <div className="flex h-full items-center justify-center text-muted-foreground"><Film className="size-8" /></div>}
        <div className="absolute inset-0 flex items-center justify-center bg-black/30 opacity-0 transition-opacity group-hover:opacity-100"><span className="flex size-12 items-center justify-center rounded-full bg-white/90 text-black"><Play className="ml-0.5 size-6 fill-current" /></span></div>
        <span className="absolute left-2 top-2 flex items-center gap-1 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider">{PLATFORM_ICONS[p] && <img src={PLATFORM_ICONS[p]} alt="" className="size-3.5 rounded-[2px]" />}{PLATFORM_NAMES[p] ?? p}</span>
        {it.progress > 0 && <div className="absolute inset-x-0 bottom-0 h-1 bg-white/20"><div className="h-full bg-red-600" style={{ width: `${Math.min(100, it.progress)}%` }} /></div>}
      </div>
      <div className="mt-1 truncate text-sm font-medium" title={it.title}>{it.title}</div>
    </div>
  );
}

/// Recordatorio en la portada: cuenta atrás o "En directo", y clic para abrir el canal.
function ReminderCard({ r, onOpen }: { r: Reminder; onOpen: () => void }) {
  const now = Date.now();
  const live = r.start <= now && now < r.stop;
  const mins = Math.max(0, Math.ceil((r.start - now) / 60_000));
  const when = live ? "En directo" : mins < 60 ? `Empieza en ${mins} min` : `${fmtDay(r.start)} · ${fmtTime(r.start)}`;
  return (
    <div className="group relative w-[260px] shrink-0 cursor-pointer" onClick={onOpen} title={live ? "Ver ahora" : "Abrir el canal"}>
      <div className={`flex aspect-video flex-col justify-between overflow-hidden rounded-lg border p-3 transition-colors ${live ? "border-red-500/60 bg-red-950/40" : "border-border bg-zinc-900 group-hover:bg-zinc-800"}`}>
        <div className="flex items-center justify-between gap-2 text-[10px] font-bold uppercase tracking-wider">
          <span className={live ? "flex items-center gap-1 text-red-400" : "text-sky-300"}>{live && <span className="size-1.5 animate-pulse rounded-full bg-red-500" />}{when}</span>
          <button type="button" onClick={(e) => { e.stopPropagation(); reminders.remove(r.id); }} title="Quitar recordatorio" className="rounded-full bg-black/40 p-1 opacity-0 transition-opacity hover:bg-black/80 group-hover:opacity-100"><X className="size-3" /></button>
        </div>
        <div className="line-clamp-2 text-sm font-semibold leading-snug">{r.title}</div>
        <div className="flex items-center gap-2 text-xs text-muted-foreground"><Logo src={r.logo} size={22} /><span className="truncate">{r.channelName}</span><span className="ml-auto shrink-0">{fmtTime(r.start)} – {fmtTime(r.stop)}</span></div>
      </div>
    </div>
  );
}

function ChannelTile({ name, logo, now, sub, onClick }: { name: string; logo: string; now: ChannelView["now"]; sub?: string; onClick: () => void }) {
  return (
    <div className="group w-[200px] shrink-0 cursor-pointer" onClick={onClick}>
      <div className="relative flex aspect-video items-center justify-center overflow-hidden rounded-lg bg-zinc-900 transition-colors group-hover:bg-zinc-800">
        <Logo src={logo} size={64} />
        {now && <span className="absolute left-2 top-2 flex items-center gap-1 rounded bg-black/60 px-1.5 text-[10px] font-bold tracking-wider text-red-400"><span className="size-1.5 animate-pulse rounded-full bg-red-500" />EN VIVO</span>}
        {(() => { const c = liveCallout(now); return c ? <span className={`absolute right-2 top-2 rounded px-1.5 py-0.5 text-[10px] font-semibold ${calloutClass(c)}`}>{c.text}</span> : null; })()}
        {now && <div className="absolute inset-x-0 bottom-0 h-1 bg-white/20"><div className="h-full bg-emerald-500" style={{ width: `${progress(now)}%` }} /></div>}
      </div>
      <div className="mt-1 truncate text-sm font-medium" title={name}>{name}</div>
      <div className="truncate text-xs text-muted-foreground">{now?.title ?? sub ?? ""}</div>
    </div>
  );
}

function MiniPoster({ f, onClick }: { f: FavItem; onClick: () => void }) {
  return (
    <div onClick={onClick} className="group w-[150px] shrink-0 cursor-pointer">
      <div className="relative aspect-[2/3] overflow-hidden rounded-lg bg-muted">
        {f.icon ? <img src={img(f.icon)} alt="" loading="lazy" className="h-full w-full object-cover transition-transform group-hover:scale-105" /> : <div className="flex h-full items-center justify-center text-muted-foreground"><Film /></div>}
      </div>
      <div className="mt-1 truncate text-sm font-medium" title={f.name}>{f.name.replace(/\s*\(\d{4}\)\s*$/, "")}</div>
      <div className="text-xs text-muted-foreground">{f.kind === "movie" ? "Película" : "Serie"}</div>
    </div>
  );
}

// ---------- hero deportivo ----------
/// Tarjeta de un evento para el modo compacto (con el reproductor abierto no cabe el banner grande).
function SportCard({ s, info, onClick }: { s: SportEvent; info: EventInfo | null | undefined; onClick: () => void }) {
  const teams = info && info.home.name && info.away.name ? info : null;
  const accent = ACCENT[s.channel.sport] ?? "from-sky-900/70";
  const [fan, setFan] = useState("");
  useEffect(() => { let a = true; setFan(""); if (teams?.home.name) teamFanart(teams.home.name, info?.sport).then((u) => a && setFan(u)); return () => { a = false; }; }, [teams?.home.name, info?.sport]);
  return (
    <div onClick={onClick} className={`group relative w-[300px] shrink-0 cursor-pointer overflow-hidden rounded-lg bg-gradient-to-br ${accent} via-zinc-900 to-zinc-950 p-3 transition-colors hover:brightness-110`}>
      {fan && <img src={img(fan)} alt="" className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-30" />}
      <div className="relative">
      <div className="flex items-center gap-2 text-[10px]">
        {s.live ? <span className="flex items-center gap-1 font-bold tracking-wider text-red-400"><span className="size-1.5 animate-pulse rounded-full bg-red-500" />EN DIRECTO{info?.state === "in" && info.clock ? ` · ${info.clock}` : ""}</span>
          : <span className="text-muted-foreground">{fmtDay(s.programme.start)} · {fmtTime(s.programme.start)}</span>}
        {(() => { const c = liveCallout(s.programme); return c ? <span className={`rounded px-1.5 py-0.5 font-semibold ${calloutClass(c)}`}>{c.text}</span> : null; })()}
        <span className="min-w-0 flex-1 truncate text-right text-muted-foreground">{info?.leagueName || s.channel.sport || "Deportes"}</span>
      </div>
      {teams ? (
        <div className="mt-2 flex items-center gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2">{teams.home.logo ? <img src={teams.home.logo} alt="" className="size-9 shrink-0 object-contain" /> : <span className="size-9 shrink-0 rounded-full bg-white/10" />}<span className="truncate text-sm font-semibold" title={teams.home.name}>{teams.home.abbr || teams.home.name}</span></div>
          <div className="shrink-0 text-lg font-black tabular-nums">{info?.state === "pre" ? <span className="text-sm text-zinc-400">VS</span> : <>{teams.home.score || "0"}<span className="mx-1 text-zinc-500">–</span>{teams.away.score || "0"}</>}</div>
          <div className="flex min-w-0 flex-1 items-center justify-end gap-2"><span className="truncate text-right text-sm font-semibold" title={teams.away.name}>{teams.away.abbr || teams.away.name}</span>{teams.away.logo ? <img src={teams.away.logo} alt="" className="size-9 shrink-0 object-contain" /> : <span className="size-9 shrink-0 rounded-full bg-white/10" />}</div>
        </div>
      ) : (
        <div className="mt-2 flex h-9 items-center gap-2"><span className="shrink-0 text-muted-foreground">{sportIcon(s.channel.sport || "Deportes")}</span><span className="line-clamp-2 text-sm font-semibold leading-tight">{s.programme.title}</span></div>
      )}
      <div className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
        <Logo src={s.channel.logo} size={18} />
        <span className="truncate">{s.channel.name}</span>
        {teams && <span className="ml-auto shrink-0 truncate">{s.programme.title.length > 28 ? "" : s.programme.title}</span>}
      </div>
      </div>
    </div>
  );
}

function Hero({ onLive, compact }: { onLive: (key: number) => void; compact: boolean }) {
  const [events, setEvents] = useState<SportEvent[] | null>(null);
  const [infos, setInfos] = useState<Record<string, EventInfo | null>>({});
  const [idx, setIdx] = useState(0);
  const [hover, setHover] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      const ev = await api.sportsEvents(24, 30).catch(() => []);
      if (!alive) return;
      setEvents(ev);
      // escudos y marcador: uno a uno para no inundar ESPN; primero los que están en juego
      for (const e of ev.slice(0, 8)) {
        const info = await enrich(e);
        if (!alive) return;
        setInfos((m) => ({ ...m, [e.programme.title]: info }));
      }
    };
    load();
    const iv = setInterval(load, 60_000);
    // al arrancar, la guía puede no estar descargada todavía: recargar cuando llegue
    const un = listen("guide-updated", () => load());
    return () => { alive = false; clearInterval(iv); un.then((f) => f()); };
  }, []);

  const slides = useMemo(() => (events ?? []).slice(0, 8), [events]);
  useEffect(() => { if (idx >= slides.length) setIdx(0); }, [slides.length, idx]);
  // fondo del hero: captura real de la emisión si está en directo; si no (o mientras llega), imagen del equipo local
  const curSafe = slides[idx] ?? slides[0];
  const infoSafe = curSafe ? infos[curSafe.programme.title] : undefined;
  const homeName = infoSafe && infoSafe.home.name && infoSafe.away.name ? infoSafe.home.name : "";
  const [bg, setBg] = useState("");
  useEffect(() => {
    let alive = true;
    setBg("");
    if (!curSafe) return;
    const key = curSafe.channel.key; const isLive = curSafe.live;
    (async () => {
      const fan = homeName ? await teamFanart(homeName, infoSafe?.sport) : "";
      if (alive && fan) setBg(fan);
      if (isLive) {
        const c = frameCache.get(key);
        let url = c && Date.now() - c.at < 180_000 ? c.url : "";
        if (!url) { url = await api.channelFrame(key).catch(() => ""); if (url) frameCache.set(key, { url, at: Date.now() }); }
        if (alive && url) setBg(url);
      }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [curSafe?.channel.key, curSafe?.programme.title, curSafe?.live, homeName, infoSafe?.sport]);
  useEffect(() => {
    if (hover || slides.length < 2) return;
    const t = setInterval(() => setIdx((i) => (i + 1) % slides.length), 8000);
    return () => clearInterval(t);
  }, [hover, slides.length]);

  if (events === null) return <div className={`mx-6 mt-4 animate-pulse rounded-xl bg-zinc-900 ${compact ? "h-32" : "h-[46vh] min-h-[360px]"}`} />;
  if (slides.length === 0) {
    return (
      <div className="mx-6 mt-4 flex h-40 items-center justify-center gap-3 rounded-xl border text-muted-foreground"><Tv className="size-5" /> Sin eventos deportivos en la guía de las próximas 24 horas.</div>
    );
  }
  // con el reproductor abierto: una fila de tarjetas en lugar del banner
  if (compact) {
    return (
      <div className="mt-4">
        <Row title={<span className="flex items-center gap-2"><Radio className="size-4 text-red-400" />Deportes hoy</span>}>
          {events.slice(0, 20).map((s) => <SportCard key={s.programme.title} s={s} info={infos[s.programme.title]} onClick={() => onLive(s.channel.key)} />)}
        </Row>
      </div>
    );
  }
  const cur = slides[idx] ?? slides[0];
  const info = infos[cur.programme.title] ?? null;
  const live = cur.live;
  const accent = ACCENT[cur.channel.sport] ?? "from-sky-900/70";
  const when = live ? "" : `${fmtDay(cur.programme.start)} · ${fmtTime(cur.programme.start)}`;
  const teams = info && info.home.name && info.away.name ? info : null;

  return (
    <section className="relative mx-6 mt-4 h-[46vh] min-h-[360px] overflow-hidden rounded-xl bg-zinc-950" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      {/* fondo: captura de la emisión o imagen del equipo; debajo, degradado del deporte y escudos difuminados */}
      <div className={`absolute inset-0 bg-gradient-to-br ${accent} via-zinc-950 to-black`} />
      {bg && <img src={img(bg)} alt="" className="absolute inset-0 h-full w-full object-cover opacity-90" />}
      {teams?.home.logo && <img src={teams.home.logo} alt="" className="pointer-events-none absolute -left-10 top-1/2 size-[420px] -translate-y-1/2 object-contain opacity-15 blur-sm" />}
      {teams?.away.logo && <img src={teams.away.logo} alt="" className="pointer-events-none absolute right-[300px] top-1/2 size-[420px] -translate-y-1/2 object-contain opacity-15 blur-sm" />}
      <div className={`absolute inset-0 bg-gradient-to-r ${bg ? "from-black/90 via-black/55 to-black/20" : "from-black/70 via-black/30 to-transparent"}`} />
      {bg && <div className="absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-black/80 to-transparent" />}

      <div className="relative flex h-full">
        <div className="flex min-w-0 flex-1 flex-col justify-center gap-3 p-8">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {live ? (
              <Badge className="gap-1 bg-red-600 text-white hover:bg-red-600"><span className="size-1.5 animate-pulse rounded-full bg-white" />EN DIRECTO{info?.state === "in" && info.clock ? ` · ${info.clock}` : ""}</Badge>
            ) : <Badge variant="secondary">{when}</Badge>}
            <Badge variant="outline" className="gap-1 border-white/20">{sportIcon(cur.channel.sport || "Deportes")}{cur.channel.sport || "Deportes"}</Badge>
            {info?.leagueName && <span className="flex items-center gap-1 text-muted-foreground">{info.leagueLogo && <img src={info.leagueLogo} alt="" className="size-4 object-contain" />}{info.leagueName}</span>}
            {cur.programme.category && !info?.leagueName && <span className="text-muted-foreground">{cur.programme.category}</span>}
          </div>

          {teams ? (
            <div className="flex items-center gap-5">
              <TeamBlock t={teams.home} />
              <div className="text-center">
                {info?.state === "in" || info?.state === "post" ? <div className="text-5xl font-black tabular-nums">{teams.home.score || "0"}<span className="mx-2 text-zinc-500">–</span>{teams.away.score || "0"}</div>
                  : <div className="text-3xl font-black text-zinc-400">VS</div>}
                {info?.state === "post" && <div className="text-xs text-muted-foreground">Final</div>}
              </div>
              <TeamBlock t={teams.away} />
            </div>
          ) : (
            <h1 className="max-w-[640px] text-4xl font-black leading-tight drop-shadow">{cur.programme.title}</h1>
          )}
          {teams && <div className="truncate text-lg font-medium text-zinc-200">{cur.programme.title}</div>}
          {cur.programme.desc && <p className="max-w-[560px] text-sm text-zinc-300 [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:2] overflow-hidden">{cur.programme.desc}</p>}

          <div className="flex items-center gap-3 pt-1">
            <Button size="lg" className="bg-white text-black hover:bg-zinc-200" onClick={() => onLive(cur.channel.key)}><Play className="fill-current" /> {live ? "Ver ahora" : "Ver canal"}</Button>
            {!live && <RemindButton ch={cur.channel} p={cur.programme} size="lg" label />}
            <div className="flex min-w-0 items-center gap-2 text-sm">
              <Logo src={cur.channel.logo} size={28} />
              <span className="truncate">{cur.channel.name}</span>
              {cur.others > 0 && <span className="shrink-0 text-xs text-muted-foreground">y {cur.others} canal{cur.others > 1 ? "es" : ""} más</span>}
            </div>
            {!live && <span className="text-xs text-muted-foreground">{fmtTime(cur.programme.start)} – {fmtTime(cur.programme.stop)}</span>}
          </div>
        </div>

        {/* columna derecha: lo que viene */}
        {slides.length > 1 && (
          <aside className="hidden w-[340px] shrink-0 flex-col justify-center gap-1 border-l border-white/10 bg-black/30 p-3 backdrop-blur-sm lg:flex">
            <div className="mb-1 px-2 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Deportes hoy</div>
            {slides.map((s, i) => {
              const inf = infos[s.programme.title];
              return (
                <button key={s.programme.title} type="button" onClick={() => setIdx(i)} className={`flex items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors ${i === idx ? "bg-white/15" : "hover:bg-white/10"}`}>
                  <span className="w-12 shrink-0 text-[11px] text-muted-foreground">{s.live ? <span className="font-bold text-red-400">LIVE</span> : fmtTime(s.programme.start)}</span>
                  {inf?.home.logo && inf.away.logo ? <span className="flex shrink-0 -space-x-1"><img src={inf.home.logo} alt="" className="size-5 object-contain" /><img src={inf.away.logo} alt="" className="size-5 object-contain" /></span> : <span className="flex w-5 shrink-0 justify-center text-muted-foreground">{sportIcon(s.channel.sport || "Deportes")}</span>}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-medium">{s.programme.title}</span>
                    <span className="block truncate text-[10px] text-muted-foreground">{s.channel.name}</span>
                  </span>
                </button>
              );
            })}
          </aside>
        )}
      </div>
      <div className="absolute bottom-3 left-8 flex gap-1.5">
        {slides.map((s, i) => <button key={s.programme.title} type="button" aria-label={`Evento ${i + 1}`} onClick={() => setIdx(i)} className={`h-1 rounded-full transition-all ${i === idx ? "w-6 bg-white" : "w-2 bg-white/40 hover:bg-white/70"}`} />)}
      </div>
    </section>
  );
}
function TeamBlock({ t }: { t: { name: string; logo: string } }) {
  return (
    <div className="flex w-[150px] flex-col items-center gap-2 text-center">
      {t.logo ? <img src={t.logo} alt="" className="size-24 object-contain drop-shadow-lg" /> : <div className="size-24 rounded-full bg-white/10" />}
      <div className="w-full truncate text-sm font-semibold">{t.name}</div>
    </div>
  );
}

// ---------- canales (favoritos y más vistos) con su programa actual ----------
function useChannelsByUrl(urls: string[]): Record<string, ChannelView | null> {
  const [map, setMap] = useState<Record<string, ChannelView | null>>({});
  const key = urls.join("\n");
  useEffect(() => {
    let alive = true;
    const load = async () => {
      const entries = await Promise.all(urls.map(async (u) => [u, await api.channelByUrl(u).catch(() => null)] as const));
      if (alive) setMap(Object.fromEntries(entries));
    };
    if (urls.length) load();
    const iv = setInterval(() => { if (urls.length) load(); }, 60_000);
    return () => { alive = false; clearInterval(iv); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return map;
}

// ---------- portada ----------
export function Home({ onLive, onResume, onOpenVod, hasVod, playing }: {
  onLive: (key: number) => void; onResume: (p: PlayItem) => void; onOpenVod: (kind: VodKind, id: string) => void; hasVod: boolean;
  /// hay un reproductor abierto encima: el hero se pliega en una fila
  playing: boolean;
}) {
  const hist = useHistory();
  const myReminders = useReminders();
  // "Seguir viendo" de Netflix / Disney+: lo manda la ventana de cada plataforma cuando se abre
  const [plat, setPlat] = useState<Record<string, PlatItem[]>>({});
  useEffect(() => {
    let alive = true;
    const load = () => api.platformsList().then((m) => alive && setPlat(m)).catch(() => {});
    load();
    const un = listen("platform-updated", load);
    return () => { alive = false; un.then((f) => f()); };
  }, []);
  const lists = useFavs();
  const [movies, setMovies] = useState<Item[]>([]);
  const [series, setSeries] = useState<Item[]>([]);
  const [msg, setMsg] = useState("");
  const openReminder = (r: Reminder) => api.channelByUrl(r.channelUrl).then((c) => { if (c) onLive(c.key); else setMsg("Ese canal ya no está en la lista"); }).catch(() => {});

  useEffect(() => {
    if (!hasVod) return;
    let alive = true;
    loadVod("movie").then((m) => alive && setMovies(m)).catch(() => {});
    loadVod("series").then((s) => alive && setSeries(s)).catch(() => {});
    return () => { alive = false; };
  }, [hasVod]);

  const continueItems = useMemo(() => hist.filter((h) => h.kind !== "live" && h.play && h.duration > 0 && h.position / h.duration < 0.96).slice(0, 20), [hist]);
  const mostWatched = useMemo(() => hist.filter((h) => h.kind === "live" && h.seconds > 0).sort((a, b) => b.seconds - a.seconds).slice(0, 15), [hist]);
  const favLive = useMemo(() => {
    const seen = new Set<string>(); const out: FavItem[] = [];
    for (const l of lists) for (const i of l.items) if (i.kind === "live" && !seen.has(i.id)) { seen.add(i.id); out.push(i); }
    return out;
  }, [lists]);
  const chans = useChannelsByUrl(useMemo(() => [...new Set([...mostWatched.map((h) => h.id), ...favLive.map((f) => f.id)])], [mostWatched, favLive]));

  const openUrl = useCallback(async (url: string, name: string) => {
    const c = chans[url] ?? await api.channelByUrl(url).catch(() => null);
    if (c) { onLive(c.key); return; }
    setMsg(`«${name}» ya no está en la lista del proveedor.`);
    setTimeout(() => setMsg(""), 4000);
  }, [chans, onLive]);

  const genreRows = (items: Item[], kind: VodKind) => {
    if (items.length === 0) return null;
    const count = new Map<string, number>();
    for (const it of items) for (const g of splitList(it.genre)) count.set(g, (count.get(g) ?? 0) + 1);
    const top = [...count.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([g]) => g);
    const recent = [...items].sort((a, b) => b.added - a.added).slice(0, 24);
    const label = kind === "movie" ? "Películas" : "Series";
    return (
      <>
        <Row title={`${label} añadidas recientemente`}>{recent.map((it) => <div key={it.id} className="shrink-0"><Poster item={it} onClick={() => onOpenVod(kind, it.id)} /></div>)}</Row>
        {top.map((g) => {
          const rows = items.filter((it) => splitList(it.genre).includes(g)).sort((a, b) => b.rating - a.rating || b.added - a.added).slice(0, 24);
          return <Row key={g} title={`${label} · ${g}`} hint={`${count.get(g)} títulos`}>{rows.map((it) => <div key={it.id} className="shrink-0"><Poster item={it} onClick={() => onOpenVod(kind, it.id)} /></div>)}</Row>;
        })}
      </>
    );
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto pb-12">
      <Hero onLive={onLive} compact={playing} />
      {msg && <div className="mx-6 mt-3 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-400">{msg}</div>}
      <div className="mt-6 space-y-7">
        {myReminders.length > 0 && (
          <Row title={<span className="flex items-center gap-2"><Bell className="size-4 text-sky-300" />Tus recordatorios</span>} hint="Aviso 5 minutos antes de empezar">
            {myReminders.map((r) => <ReminderCard key={r.id} r={r} onOpen={() => openReminder(r)} />)}
          </Row>
        )}
        {continueItems.length > 0 && (
          <Row title="Seguir viendo">
            {continueItems.map((h) => <ContinueCard key={h.kind + h.id} h={h} onPlay={() => h.play && onResume({ ...h.play, resume: h.position })} onRemove={() => history.remove(h.kind, h.id)} />)}
          </Row>
        )}
        {Object.entries(plat).filter(([, v]) => v.length > 0).map(([p, v]) => (
          <Row key={p} title={`Seguir viendo en ${PLATFORM_NAMES[p] ?? p}`} hint="Se abre en la ventana de la plataforma">
            {v.map((it) => <PlatformCard key={it.path} p={p} it={it} />)}
          </Row>
        ))}
        {mostWatched.length > 0 && (
          <Row title={<span className="flex items-center gap-2"><Radio className="size-4 text-red-400" />Canales más vistos</span>}>
            {mostWatched.map((h) => { const c = chans[h.id]; return <ChannelTile key={h.id} name={c?.name ?? h.name} logo={c?.logo ?? h.poster} now={c?.now ?? null} sub={`${fmtHours(h.seconds)} vistos`} onClick={() => openUrl(h.id, h.name)} />; })}
          </Row>
        )}
        {favLive.length > 0 && (
          <Row title={<span className="flex items-center gap-2"><Star className="size-4 fill-yellow-400 text-yellow-400" />Canales favoritos</span>}>
            {favLive.map((f) => { const c = chans[f.id]; return <ChannelTile key={f.id} name={c?.name ?? f.name} logo={c?.logo ?? f.icon} now={c?.now ?? null} onClick={() => openUrl(f.id, f.name)} />; })}
          </Row>
        )}
        {lists.map((l) => {
          const vod = l.items.filter((i) => i.kind !== "live");
          return vod.length > 0 && (
            <Row key={l.id} title={<span className="flex items-center gap-2"><Star className="size-4 fill-yellow-400 text-yellow-400" />{l.name}</span>} hint={`${vod.length} títulos`}>
              {vod.map((f) => <MiniPoster key={f.kind + f.id} f={f} onClick={() => onOpenVod(f.kind as VodKind, f.id)} />)}
            </Row>
          );
        })}
        {genreRows(movies, "movie")}
        {genreRows(series, "series")}
        {hasVod && movies.length === 0 && series.length === 0 && <div className="px-6 text-sm text-muted-foreground">Cargando películas y series…</div>}
      </div>
    </div>
  );
}
