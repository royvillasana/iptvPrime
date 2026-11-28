import { useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, img, type PlayItem, type VodKind } from "@/lib/api";
import { Film, Loader2, Play, Search, Star, X } from "lucide-react";
import { genreIcon, AllIcon } from "@/lib/icons";
import { useFavs } from "@/lib/favs";
import { FavButton } from "./Favorites";

interface Item {
  id: string; name: string; poster: string; rating: number; categoryId: string; year: string; date: string;
  genre: string; cast: string; plot: string; tmdbId: string; ext: string; added: number;
}
type Raw = Record<string, unknown>;
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const num = (v: unknown) => { const n = parseFloat(str(v)); return Number.isFinite(n) ? n : 0; };
const splitList = (s: string) => s.split(/[,/|]/).map((x) => x.trim()).filter(Boolean);
const yearOf = (name: string, date: string) => (date.match(/\d{4}/)?.[0]) || (name.match(/\((\d{4})\)/)?.[1]) || "";

function normalize(kind: VodKind, r: Raw): Item {
  const name = str(r.name);
  return kind === "movie"
    ? { id: str(r.stream_id), name, poster: str(r.stream_icon), rating: num(r.rating), categoryId: str(r.category_id), year: yearOf(name, str(r.release_date)), date: str(r.release_date), genre: str(r.genre), cast: str(r.cast), plot: str(r.plot), tmdbId: str(r.tmdb_id), ext: str(r.container_extension) || "mp4", added: num(r.added) }
    : { id: str(r.series_id), name, poster: str(r.cover), rating: num(r.rating), categoryId: str(r.category_id), year: yearOf(name, str(r.release_date) || str(r.releaseDate)), date: str(r.release_date) || str(r.releaseDate), genre: str(r.genre), cast: str(r.cast), plot: str(r.plot), tmdbId: str(r.tmdb_id), ext: "", added: num(r.last_modified) };
}

function Poster({ item, onClick, sub }: { item: Item; onClick: () => void; sub?: string }) {
  return (
    <div onClick={onClick} className="group w-[150px] cursor-pointer">
      <div className="relative aspect-[2/3] overflow-hidden rounded-lg bg-muted">
        {item.poster ? <img src={img(item.poster)} alt="" loading="lazy" className="h-full w-full object-cover transition-transform group-hover:scale-105" /> : <div className="flex h-full items-center justify-center text-muted-foreground"><Film /></div>}
        {item.rating > 0 && <span className="absolute right-1 top-1 flex items-center gap-0.5 rounded bg-black/70 px-1 text-[11px]"><Star className="size-3 fill-yellow-400 text-yellow-400" />{item.rating.toFixed(1)}</span>}
      </div>
      <div className="mt-1 truncate text-sm font-medium" title={item.name}>{item.name.replace(/\s*\(\d{4}\)\s*$/, "")}</div>
      <div className="truncate text-xs text-muted-foreground">{sub ?? item.year}</div>
    </div>
  );
}

export function VodView({ kind, onPlay, tmdb }: { kind: VodKind; onPlay: (p: PlayItem) => void; tmdb: boolean }) {
  const [cats, setCats] = useState<{ id: string; name: string }[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [cat, setCat] = useState("");
  const [genre, setGenre] = useState("");
  const [actor, setActor] = useState("");
  const [actorIds, setActorIds] = useState<Set<string> | null>(null);
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<"added" | "year" | "yearAsc" | "rating" | "name">("added");
  const [meta, setMeta] = useState<{ done: number; total: number; running: boolean } | null>(null);
  const [limit, setLimit] = useState(120);
  const [sel, setSel] = useState<Item | null>(null);
  const [list, setList] = useState("");
  const lists = useFavs();
  const sentinel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true); setError("");
    Promise.all([api.vodCategories(kind), api.vodList(kind)]).then(([c, l]) => {
      if (!alive) return;
      setCats(c.map((x) => ({ id: str(x.category_id), name: str(x.category_name) })));
      setItems((l as Raw[]).map((r) => normalize(kind, r)));
    }).catch((e) => alive && setError(String(e))).finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [kind]);

  const genres = useMemo(() => {
    const m = new Map<string, number>();
    for (const it of items) for (const g of splitList(it.genre)) m.set(g, (m.get(g) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 24).map(([name, count]) => ({ name, count }));
  }, [items]);

  const filtered = useMemo(() => {
    const qq = q.trim().toLowerCase();
    const inList = list ? new Set(lists.find((l) => l.id === list)?.items.filter((i) => i.kind === kind).map((i) => i.id) ?? []) : null;
    let r = items.filter((it) =>
      (!inList || inList.has(it.id)) &&
      (!cat || it.categoryId === cat) &&
      (!genre || splitList(it.genre).includes(genre)) &&
      (!actor || (actorIds ? actorIds.has(it.id) : it.cast.toLowerCase().includes(actor.toLowerCase()))) &&
      (!qq || it.name.toLowerCase().includes(qq) || it.cast.toLowerCase().includes(qq)));
    const yr = (it: Item) => Number(it.year) || 0;
    if (sort === "rating") r = [...r].sort((a, b) => b.rating - a.rating);
    else if (sort === "year") r = [...r].sort((a, b) => yr(b) - yr(a) || b.date.localeCompare(a.date) || b.added - a.added);
    else if (sort === "yearAsc") r = [...r].sort((a, b) => (yr(a) || 9999) - (yr(b) || 9999) || a.date.localeCompare(b.date));
    else if (sort === "name") r = [...r].sort((a, b) => a.name.localeCompare(b.name));
    else r = [...r].sort((a, b) => b.added - a.added);
    return r;
  }, [items, cat, genre, actor, actorIds, q, sort, list, lists, kind]);

  useEffect(() => { setLimit(120); }, [cat, genre, actor, q, sort, list]);
  // mientras el backend completa las fechas de estreno, refrescar la lista cada 20 s
  useEffect(() => {
    let alive = true;
    let wasRunning = false;
    const tick = async () => {
      const m = await api.vodMetaProgress().catch(() => null);
      if (!alive) return;
      setMeta(m);
      // refrescar mientras corre y una última vez al terminar, para recoger las últimas fechas
      if (m?.running || wasRunning) { const l = await api.vodList(kind).catch(() => null); if (alive && l) setItems((l as Raw[]).map((r) => normalize(kind, r))); }
      wasRunning = !!m?.running;
    };
    tick();
    const id = setInterval(() => { if (document.visibilityState === "visible") tick(); }, 20_000);
    return () => { alive = false; clearInterval(id); };
  }, [kind]);
  useEffect(() => {
    const el = sentinel.current; if (!el) return;
    const io = new IntersectionObserver((e) => { if (e[0].isIntersecting) setLimit((l) => l + 120); });
    io.observe(el); return () => io.disconnect();
  }, []);

  // filtro por actor: en series el reparto viene en la lista; en películas se resuelve vía TMDB (si hay clave)
  async function pickActor(name: string) {
    setGenre(""); setCat(""); setActor(name); setActorIds(null); setSel(null);
    if (kind === "movie" && tmdb) {
      try {
        const p = await api.tmdb("search/person", `query=${encodeURIComponent(name)}`);
        const first = (p.results as Raw[] | undefined)?.[0];
        if (!first) return;
        const credits = await api.tmdb(`person/${first.id}/movie_credits`);
        const ids = new Set((credits.cast as Raw[] | undefined ?? []).map((c) => str(c.id)));
        setActorIds(new Set(items.filter((it) => ids.has(it.tmdbId)).map((it) => it.id)));
      } catch { /* sin resultados */ }
    }
  }

  const catName = (id: string) => cats.find((c) => c.id === id)?.name ?? "";

  return (
    <div className="flex min-h-0 flex-1">
      <aside className="flex w-[240px] shrink-0 flex-col overflow-y-auto border-r">
        <div className="px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Mis listas</div>
        {lists.map((l) => {
          const n = l.items.filter((i) => i.kind === kind).length;
          return <div key={l.id} onClick={() => { setList(l.id === list ? "" : l.id); setCat(""); }} className={`flex cursor-pointer items-center gap-2 px-3 py-1 text-sm hover:bg-accent ${l.id === list ? "bg-accent font-medium" : ""}`}><Star className="size-4 shrink-0 text-yellow-400" /><span className="flex-1 truncate">{l.name}</span><span className="text-xs text-muted-foreground">{n}</span></div>;
        })}
        <div className="px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Categorías</div>
        <div onClick={() => { setCat(""); setList(""); }} className={`flex cursor-pointer items-center gap-2 px-3 py-1 text-sm hover:bg-accent ${!cat && !list ? "bg-accent font-medium" : ""}`}><span className="flex w-5 justify-center"><AllIcon className="size-4" /></span><span className="flex-1">Todas</span><span className="text-xs text-muted-foreground">{items.length}</span></div>
        {cats.map((c) => {
          const n = items.filter((i) => i.categoryId === c.id).length;
          return <div key={c.id} onClick={() => { setCat(c.id === cat ? "" : c.id); setList(""); }} className={`flex cursor-pointer items-center gap-2 px-3 py-1 text-sm hover:bg-accent ${c.id === cat ? "bg-accent font-medium" : ""}`}><span className="flex w-5 shrink-0 justify-center">{genreIcon(c.name)}</span><span className="flex-1 truncate">{c.name}</span><span className="text-xs text-muted-foreground">{n}</span></div>;
        })}
        {genres.length > 0 && (
          <>
            <div className="mt-2 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Géneros</div>
            <div className="flex flex-wrap gap-1 px-3 pb-3">
              {genres.map((g) => <Badge key={g.name} variant={g.name === genre ? "default" : "outline"} className="cursor-pointer" onClick={() => setGenre(g.name === genre ? "" : g.name)}>{genreIcon(g.name)}{g.name} <span className="opacity-60">{g.count}</span></Badge>)}
            </div>
          </>
        )}
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2">
          <div className="relative min-w-[240px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} className="pl-9" placeholder={kind === "movie" ? "Buscar película…" : "Buscar serie o actor…"} />
          </div>
          <select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} className="h-9 rounded-md border bg-background px-2 text-sm">
            <option value="added">Añadidas recientemente</option><option value="year">Año de estreno (nuevas primero)</option><option value="yearAsc">Año de estreno (antiguas primero)</option><option value="rating">Mejor valoradas</option><option value="name">Nombre</option>
          </select>
          {meta?.running && <span className="flex items-center gap-1 text-xs text-muted-foreground"><Loader2 className="size-3 animate-spin" />Fechas {meta.done}/{meta.total}</span>}
          {actor && <Badge className="cursor-pointer" onClick={() => { setActor(""); setActorIds(null); }}>Actor: {actor} <X className="ml-1 size-3" /></Badge>}
          <span className="text-xs text-muted-foreground">{filtered.length} títulos</span>
          {loading && <Loader2 className="size-4 animate-spin" />}
        </div>
        {error && <div className="p-4 text-sm text-red-400">{error}</div>}
        <div className="flex flex-wrap gap-4 overflow-y-auto p-4">
          {filtered.slice(0, limit).map((it) => <Poster key={it.id} item={it} onClick={() => setSel(it)} />)}
          <div ref={sentinel} className="h-1 w-full" />
        </div>
      </div>

      <Detail kind={kind} item={sel} all={items} onClose={() => setSel(null)} onOpen={setSel} onPlay={onPlay} onActor={pickActor} onGenre={(g) => { setGenre(g); setSel(null); }} tmdb={tmdb} catName={catName} />
    </div>
  );
}

function CastStrip({ cast, onActor }: { cast: { name: string; role: string; pic: string }[]; onActor: (n: string) => void }) {
  const [pics, setPics] = useState<Record<string, string>>({});
  useEffect(() => {
    let alive = true;
    cast.filter((c) => !c.pic).forEach((c) => api.personPhoto(c.name).then((p) => { if (alive && p) setPics((m) => ({ ...m, [c.name]: p })); }).catch(() => {}));
    return () => { alive = false; };
  }, [cast]);
  return (
    <div>
      <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Reparto <span className="font-normal normal-case">(clic para ver más títulos del actor)</span></div>
      <div className="flex gap-3 overflow-x-auto pb-1">
        {cast.map((c) => {
          const pic = c.pic || pics[c.name];
          return (
            <div key={c.name} className="w-[84px] shrink-0 cursor-pointer text-center" onClick={() => onActor(c.name)} title={c.name}>
              {pic ? <img src={pic} alt="" loading="lazy" className="mx-auto size-[68px] rounded-full object-cover" />
                : <div className="mx-auto flex size-[68px] items-center justify-center rounded-full bg-muted text-lg font-semibold text-muted-foreground">{c.name.split(" ").map((w) => w[0]).slice(0, 2).join("")}</div>}
              <div className="mt-1 truncate text-xs">{c.name}</div>
              {c.role && <div className="truncate text-[10px] text-muted-foreground">{c.role}</div>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Detail({ kind, item, all, onClose, onOpen, onPlay, onActor, onGenre, tmdb, catName }: {
  kind: VodKind; item: Item | null; all: Item[]; onClose: () => void; onOpen: (i: Item) => void; onPlay: (p: PlayItem) => void;
  onActor: (n: string) => void; onGenre: (g: string) => void; tmdb: boolean; catName: (id: string) => string;
}) {
  const [info, setInfo] = useState<Raw | null>(null);
  const [episodes, setEpisodes] = useState<Record<string, Raw[]>>({});
  const [season, setSeason] = useState("");
  const [related, setRelated] = useState<Item[]>([]);
  const [castPics, setCastPics] = useState<{ name: string; role: string; pic: string }[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!item) return;
    let alive = true;
    setInfo(null); setEpisodes({}); setRelated([]); setCastPics([]); setBusy(true);
    api.vodInfo(kind, item.id).then(async (r) => {
      if (!alive) return;
      const inf = (r.info as Raw) ?? {};
      setInfo(inf);
      const eps = (r.episodes as Record<string, Raw[]>) ?? {};
      setEpisodes(eps); setSeason(Object.keys(eps)[0] ?? "");
      // relacionados: por reparto y género (local) y, para películas con clave TMDB, "similares" de TMDB que existan en tu lista
      const genres = new Set(splitList(str(inf.genre) || item.genre));
      const cast = new Set(splitList(str(inf.cast) || item.cast).map((c) => c.toLowerCase()));
      let rel: Item[] = [];
      if (kind === "movie" && tmdb && item.tmdbId) {
        try {
          const sim = await api.tmdb(`movie/${item.tmdbId}/similar`);
          const ids = new Set(((sim.results as Raw[]) ?? []).map((x) => str(x.id)));
          rel = all.filter((o) => o.id !== item.id && ids.has(o.tmdbId));
          const cr = await api.tmdb(`movie/${item.tmdbId}/credits`);
          setCastPics(((cr.cast as Raw[]) ?? []).slice(0, 12).map((c) => ({ name: str(c.name), role: str(c.character), pic: c.profile_path ? `https://image.tmdb.org/t/p/w185${c.profile_path}` : "" })));
        } catch { /* sin TMDB */ }
      }
      if (rel.length < 12) {
        const scored = all.filter((o) => o.id !== item.id && !rel.includes(o)).map((o) => {
          const og = splitList(o.genre), oc = splitList(o.cast).map((c) => c.toLowerCase());
          let s = og.filter((g) => genres.has(g)).length * 2 + oc.filter((c) => cast.has(c)).length * 3;
          if (o.categoryId === item.categoryId) s += 1;
          return { o, s };
        }).filter((x) => x.s > 1).sort((a, b) => b.s - a.s || b.o.rating - a.o.rating).slice(0, 18 - rel.length);
        rel = [...rel, ...scored.map((x) => x.o)];
      }
      if (rel.length < 8) rel = [...rel, ...all.filter((o) => o.categoryId === item.categoryId && o.id !== item.id && !rel.includes(o)).sort((a, b) => b.rating - a.rating).slice(0, 12 - rel.length)];
      setRelated(rel);
    }).catch(() => {}).finally(() => alive && setBusy(false));
    return () => { alive = false; };
  }, [item, kind, all, tmdb]);

  if (!item) return null;
  const plot = str(info?.plot) || item.plot;
  const genre = str(info?.genre) || item.genre;
  const cast = splitList(str(info?.cast) || item.cast);
  const director = str(info?.director);
  const date = str(info?.releasedate || info?.releaseDate) || item.year;
  const duration = str(info?.duration) || (info?.episode_run_time ? `${str(info.episode_run_time)} min/ep` : "");
  const backdropRaw = info?.backdrop_path;
  const backdrop = Array.isArray(backdropRaw) ? str(backdropRaw[0]) : (str(backdropRaw).startsWith("http") ? str(backdropRaw) : "");
  const poster = str(info?.movie_image || info?.cover) || item.poster;
  const rating = num(info?.rating) || item.rating;

  const playMovie = async () => {
    const url = await api.vodUrl("movie", item.id, item.ext);
    onPlay({ kind: "vod", url, title: item.name, subtitle: [date, duration, genre].filter(Boolean).join(" · "), poster, plot });
    onClose();
  };
  const playEpisode = async (ep: Raw) => {
    const url = await api.vodUrl("series", str(ep.id), str(ep.container_extension) || "mkv");
    const epInfo = (ep.info as Raw) ?? {};
    onPlay({ kind: "vod", url, title: `${item.name} · T${str(ep.season)}E${str(ep.episode_num)}`, subtitle: str(ep.title), poster: str(epInfo.movie_image) || poster, plot: str(epInfo.plot) || plot });
    onClose();
  };

  return (
    <Dialog open={!!item} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-x-hidden overflow-y-auto sm:max-w-5xl">
        {backdrop && <div className="absolute inset-x-0 top-0 -z-10 h-56 bg-cover bg-center opacity-25 [mask-image:linear-gradient(to_bottom,black,transparent)]" style={{ backgroundImage: `url(${img(backdrop)})` }} />}
        <DialogHeader>
          <DialogTitle className="text-2xl">{item.name}</DialogTitle>
          <DialogDescription className="flex flex-wrap items-center gap-2">
            {rating > 0 && <span className="flex items-center gap-1"><Star className="size-3.5 fill-yellow-400 text-yellow-400" />{rating.toFixed(1)}</span>}
            {date && <span>{date}</span>}{duration && <span>· {duration}</span>}
            {catName(item.categoryId) && <span>· {catName(item.categoryId)}</span>}
            {busy && <Loader2 className="size-3.5 animate-spin" />}
          </DialogDescription>
        </DialogHeader>
        <div className="grid min-w-0 gap-5 sm:grid-cols-[200px_minmax(0,1fr)]">
          <div>
            {poster ? <img src={img(poster)} alt="" className="w-full rounded-lg" /> : <div className="aspect-[2/3] rounded-lg bg-muted" />}
            {kind === "movie" && <Button className="mt-3 w-full" onClick={playMovie}><Play /> Reproducir</Button>}
            <div className="mt-2"><FavButton size="sm" className="w-full" item={{ kind, id: item.id, name: item.name, icon: poster, ext: item.ext }} /></div>
          </div>
          <div className="min-w-0 space-y-3">
            {genre && <div className="flex flex-wrap gap-1">{splitList(genre).map((g) => <Badge key={g} variant="secondary" className="cursor-pointer" onClick={() => onGenre(g)}>{g}</Badge>)}</div>}
            {plot && <p className="text-sm text-muted-foreground">{plot}</p>}
            {director && <div className="text-sm"><span className="text-muted-foreground">Dirección:</span> {director}</div>}
            {(castPics.length > 0 || cast.length > 0) && (
              <CastStrip cast={castPics.length > 0 ? castPics : cast.slice(0, 12).map((n) => ({ name: n, role: "", pic: "" }))} onActor={onActor} />
            )}
            {kind === "movie" && !tmdb && <p className="text-xs text-muted-foreground">Con una clave de TMDB en ⚙︎ tendrás además títulos por actor y películas similares más precisas.</p>}
            {kind === "series" && Object.keys(episodes).length > 0 && (
              <div>
                <div className="mb-1 flex flex-wrap gap-1">
                  {Object.keys(episodes).map((s) => <Badge key={s} variant={s === season ? "default" : "outline"} className="cursor-pointer" onClick={() => setSeason(s)}>Temporada {s}</Badge>)}
                </div>
                <div className="max-h-64 divide-y overflow-y-auto rounded-md border">
                  {(episodes[season] ?? []).map((ep) => {
                    const ei = (ep.info as Raw) ?? {};
                    return (
                      <div key={str(ep.id)} className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-accent" onClick={() => playEpisode(ep)}>
                        {str(ei.movie_image) ? <img src={img(str(ei.movie_image))} alt="" className="h-12 w-20 rounded object-cover" loading="lazy" /> : <div className="h-12 w-20 rounded bg-muted" />}
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium">{str(ep.episode_num)}. {str(ep.title).replace(new RegExp(`^${item.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*-\\s*`), "")}</div>
                          {str(ei.plot) && <div className="line-clamp-1 text-xs text-muted-foreground">{str(ei.plot)}</div>}
                        </div>
                        {str(ei.duration) && <span className="text-xs text-muted-foreground">{str(ei.duration)}</span>}
                        <Play className="size-4" />
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
        {related.length > 0 && (
          <div className="min-w-0 max-w-full">
            <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{kind === "movie" ? "Películas relacionadas" : "Series relacionadas"}</div>
            <div className="flex gap-3 overflow-x-auto pb-2">{related.map((r) => <div key={r.id} className="shrink-0"><Poster item={r} onClick={() => onOpen(r)} /></div>)}</div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
