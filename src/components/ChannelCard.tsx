import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Logo } from "./Logo";
import { FavButton } from "./Favorites";
import { fmtTime, fmtDay, progress, type ChannelView, type LaterItem } from "@/lib/api";
import { liveCallout, calloutClass, type Callout } from "@/lib/callouts";
import { RemindButton } from "./RemindButton";

/// Aviso contextual de una línea ("Empieza en 12 min", "Termina en 8 min"…)
export const CalloutTag = ({ c }: { c: Callout | null }) => c ? <span className={`ml-2 rounded px-1.5 py-0.5 align-middle text-[10px] font-semibold ${calloutClass(c)}`}>{c.text}</span> : null;

const Live = () => <span className="mr-1.5 text-[10px] font-bold tracking-wider text-emerald-400">EN VIVO</span>;

export function ChannelCard({ v, onOpen }: { v: ChannelView; onOpen: (key: number) => void }) {
  const n = v.now;
  return (
    <Card className="cursor-pointer gap-0 p-3 transition-colors hover:border-primary/60" onClick={() => onOpen(v.key)}>
      <div className="flex gap-3">
        <Logo src={v.logo} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate font-semibold">{v.name}</span>
            <span className="flex items-center gap-1"><span className="max-w-[140px] truncate text-xs text-muted-foreground">{v.group}</span>
              <FavButton item={{ kind: "live", id: v.url, name: v.name, icon: v.logo, ext: "" }} className="size-7" /></span>
          </div>
          {n ? (
            <>
              <div className="mt-0.5 leading-snug">
                <Live />
                {n.title}
                {n.category && <Badge variant="secondary" className="ml-1.5 align-middle">{n.category}</Badge>}
              </div>
              <div className="text-xs text-muted-foreground">{fmtTime(n.start)} – {fmtTime(n.stop)}<CalloutTag c={liveCallout(n)} /></div>
              {n.desc && <p className="mt-1 line-clamp-2 text-[13px] text-muted-foreground">{n.desc}</p>}
              <div className="mt-2 h-[3px] overflow-hidden rounded bg-muted">
                <div className="h-full bg-emerald-500" style={{ width: `${progress(n)}%` }} />
              </div>
              {v.next && (
                <div className="mt-1.5 flex items-center gap-2 text-xs text-muted-foreground">
                  <span className="min-w-0 truncate">Después: <span className="text-foreground">{v.next.title}</span> · {fmtTime(v.next.start)}</span>
                  <RemindButton ch={v} p={v.next} />
                </div>
              )}
            </>
          ) : (
            <div className="mt-1 text-xs text-amber-500">{v.hasEpg ? "Sin programa en este momento" : "Este canal no tiene guía en el EPG"}</div>
          )}
        </div>
      </div>
    </Card>
  );
}

export function LaterCard({ item, onOpen }: { item: LaterItem; onOpen: (key: number) => void }) {
  const { channel: c, programme: p } = item;
  return (
    <Card className="cursor-pointer gap-0 p-3 transition-colors hover:border-primary/60" onClick={() => onOpen(c.key)}>
      <div className="flex gap-3">
        <Logo src={c.logo} />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <span className="truncate font-semibold">{c.name}</span>
            <span className="max-w-[45%] truncate text-xs text-muted-foreground">{c.group}</span>
          </div>
          <div className="mt-0.5 leading-snug">
            {item.live && <Live />}
            {p.title}
            {p.category && <Badge variant="secondary" className="ml-1.5 align-middle">{p.category}</Badge>}
          </div>
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span>{fmtDay(p.start)} {fmtTime(p.start)} – {fmtTime(p.stop)}<CalloutTag c={liveCallout(p)} /></span>
            <span className="ml-auto"><RemindButton ch={c} p={p} /></span>
          </div>
          {p.desc && <p className="mt-1 line-clamp-2 text-[13px] text-muted-foreground">{p.desc}</p>}
        </div>
      </div>
    </Card>
  );
}
