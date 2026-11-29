import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Logo } from "./Logo";
import { FavButton } from "./Favorites";
import { api, fmtTime, type Filter, type GridRow } from "@/lib/api";
import { ChevronLeft, ChevronRight, Loader2 } from "lucide-react";

const PX_PER_HOUR = 320;
const ROW_H = 64;
const LEFT_W = 230;
const HEADER_H = 36;
const HOURS = 24;
const BUFFER = 8;

const startOfDay = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x.getTime(); };
const fmtDate = (ms: number) => new Date(ms).toLocaleDateString("es", { weekday: "short", day: "2-digit", month: "2-digit" });

export function GridView({ q, filter, onlyEpg, onOpen, refreshKey, playingKey }: {
  /// canal que se está reproduciendo: su fila se destaca y se trae a la vista
  playingKey?: number | null;
  q: string; filter: Filter; onlyEpg: boolean; onOpen: (key: number) => void; refreshKey: number;
}) {
  const [dayOffset, setDayOffset] = useState(0);
  const [rows, setRows] = useState<GridRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(600);
  const [now, setNow] = useState(Date.now());
  const ref = useRef<HTMLDivElement>(null);
  // al abrir un canal, su fila se coloca a la vista (una vez por canal)
  const lastScrolledKey = useRef<number | null>(null);
  useEffect(() => {
    if (playingKey === null || playingKey === undefined || lastScrolledKey.current === playingKey || !ref.current) return;
    const idx = rows.findIndex((r) => r.key === playingKey);
    if (idx < 0) return;
    lastScrolledKey.current = playingKey;
    const el = ref.current;
    const y = HEADER_H + idx * ROW_H;
    if (y < el.scrollTop || y + ROW_H > el.scrollTop + el.clientHeight) el.scrollTop = Math.max(0, y - el.clientHeight / 2);
  }, [playingKey, rows]);
  const didAutoScroll = useRef(false);

  const from = useMemo(() => startOfDay(new Date()) + dayOffset * 86_400_000, [dayOffset]);
  const to = from + HOURS * 3_600_000;
  const totalW = HOURS * PX_PER_HOUR;
  const x = (ms: number) => ((ms - from) / 3_600_000) * PX_PER_HOUR;

  useEffect(() => {
    let alive = true;
    setLoading(true);
    api.grid(q, filter, onlyEpg, from, to).then((r) => { if (alive) { setRows(r); setLoading(false); } });
    return () => { alive = false; };
  }, [q, filter, onlyEpg, from, to, refreshKey]);

  useEffect(() => {
    const el = ref.current; if (!el) return;
    const ro = new ResizeObserver(() => setViewH(el.clientHeight));
    ro.observe(el); setViewH(el.clientHeight);
    return () => ro.disconnect();
  }, []);

  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, []);

  // al abrir la parrilla de hoy, situar la hora actual a la izquierda
  useEffect(() => {
    const el = ref.current; if (!el || didAutoScroll.current || rows.length === 0) return;
    if (dayOffset === 0) el.scrollLeft = Math.max(0, x(now) - PX_PER_HOUR * 0.5);
    didAutoScroll.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);

  const goNow = () => { setDayOffset(0); const el = ref.current; if (el) el.scrollLeft = Math.max(0, x(Date.now()) - PX_PER_HOUR * 0.5); };

  const first = Math.max(0, Math.floor(scrollTop / ROW_H) - BUFFER);
  const last = Math.min(rows.length, Math.ceil((scrollTop + viewH) / ROW_H) + BUFFER);
  const hours = Array.from({ length: HOURS }, (_, i) => from + i * 3_600_000);
  const nowVisible = now >= from && now < to;

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 px-4 py-1.5 text-sm">
        <Button size="sm" variant="outline" onClick={() => setDayOffset((d) => d - 1)}><ChevronLeft /></Button>
        <Button size="sm" variant={dayOffset === 0 ? "default" : "outline"} onClick={goNow}>Ahora</Button>
        <span className="min-w-[120px] text-center capitalize">{fmtDate(from)}</span>
        <Button size="sm" variant="outline" onClick={() => setDayOffset((d) => d + 1)}><ChevronRight /></Button>
        <span className="ml-2 text-muted-foreground">{rows.length} canales</span>
        {loading && <Loader2 className="size-4 animate-spin text-muted-foreground" />}
      </div>

      <div ref={ref} className="relative flex-1 overflow-auto border-t" onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}>
        <div style={{ width: LEFT_W + totalW, height: HEADER_H + rows.length * ROW_H, position: "relative" }}>
          {/* cabecera de horas */}
          <div className="sticky top-0 z-30 flex bg-background" style={{ height: HEADER_H, width: LEFT_W + totalW }}>
            <div className="sticky left-0 z-40 shrink-0 border-b border-r bg-background" style={{ width: LEFT_W }} />
            <div className="relative border-b" style={{ width: totalW }}>
              {hours.map((h) => (
                <div key={h} className="absolute top-0 flex h-full items-center border-l pl-2 text-xs text-muted-foreground" style={{ left: x(h), width: PX_PER_HOUR }}>
                  {fmtTime(h)}
                </div>
              ))}
            </div>
          </div>

          {/* filas visibles */}
          {rows.slice(first, last).map((r, i) => {
            const idx = first + i;
            return (
              <div key={r.key} className={`absolute flex border-b ${r.key === playingKey ? "bg-emerald-500/10 ring-1 ring-inset ring-emerald-500/60" : ""}`} style={{ top: HEADER_H + idx * ROW_H, height: ROW_H, width: LEFT_W + totalW }}>
                <div className={`sticky left-0 z-20 flex shrink-0 cursor-pointer items-center gap-2 border-r px-2 hover:bg-accent ${r.key === playingKey ? "border-l-4 border-l-emerald-500 bg-emerald-950" : "bg-background"}`}
                  style={{ width: LEFT_W }} onClick={() => onOpen(r.key)} title={`${r.name} · ${r.group}`}>
                  <Logo src={r.logo} size={40} />
                  <div className="min-w-0 flex-1">
                    <div className={`truncate text-sm font-medium ${r.key === playingKey ? "text-emerald-300" : ""}`}>{r.name}</div>
                    <div className="truncate text-[11px] text-muted-foreground">{r.key === playingKey ? <span className="font-bold tracking-wider text-emerald-400">EN REPRODUCCIÓN</span> : r.group}</div>
                  </div>
                  <FavButton item={{ kind: "live", id: r.url, name: r.name, icon: r.logo, ext: "" }} className="size-7 shrink-0" />
                </div>
                <div className="relative" style={{ width: totalW }}>
                  {!r.hasEpg && <div className="flex h-full items-center pl-2 text-xs text-muted-foreground/50">Sin guía</div>}
                  {r.programmes.map((p) => {
                    const l = Math.max(0, x(p.start)), rgt = Math.min(totalW, x(p.stop));
                    const w = Math.max(2, rgt - l);
                    const live = p.start <= now && now < p.stop;
                    return (
                      <div key={p.start} onClick={() => onOpen(r.key)} title={`${p.title}\n${fmtTime(p.start)} – ${fmtTime(p.stop)}${p.desc ? "\n" + p.desc : ""}`}
                        className={`absolute inset-y-1.5 cursor-pointer overflow-hidden rounded-md border px-2 py-1 text-xs transition-colors hover:border-primary ${live ? "border-emerald-600/60 bg-emerald-500/15" : "bg-card"}`}
                        style={{ left: l, width: w }}>
                        <div className="truncate font-medium">{p.title}</div>
                        <div className="truncate text-muted-foreground">{fmtTime(p.start)} – {fmtTime(p.stop)}{p.category ? ` · ${p.category}` : ""}</div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}

          {/* línea de ahora */}
          {nowVisible && (
            <div className="pointer-events-none absolute top-0 z-30 w-px bg-red-500" style={{ left: LEFT_W + x(now), height: HEADER_H + rows.length * ROW_H }}>
              <div className="absolute -left-1 top-0 size-2 rounded-full bg-red-500" />
            </div>
          )}

          {rows.length === 0 && !loading && (
            <div className="absolute left-0 top-10 w-full py-20 text-center text-muted-foreground">Sin canales que mostrar.</div>
          )}
        </div>
      </div>
    </div>
  );
}
