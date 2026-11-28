import { useEffect, useState, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { findEvent, loadMatch, type Match, type Player, type Team } from "@/lib/sports";
import { ArrowDownLeft, ArrowUpRight } from "lucide-react";
import { Pitch } from "./Pitch";

export type MatchState = "idle" | "searching" | "none" | "ok";

/** Busca el partido del programa y lo refresca cada minuto. */
export function useMatch(sport: string, title: string | null): { match: Match | null; state: MatchState } {
  const [match, setMatch] = useState<Match | null>(null);
  const [state, setState] = useState<MatchState>("idle");
  useEffect(() => {
    let alive = true, timer: ReturnType<typeof setInterval> | null = null;
    setMatch(null);
    if (!title) { setState("idle"); return; }
    setState("searching");
    (async () => {
      const ev = await findEvent(sport, title).catch(() => null);
      if (!alive) return;
      if (!ev) { setState("none"); return; }
      const refresh = async () => { try { const m = await loadMatch(ev.sport, ev.league, ev.leagueName, ev.id); if (alive) { setMatch(m); setState("ok"); } } catch { /* siguiente ciclo */ } };
      await refresh();
      timer = setInterval(refresh, 60_000);
    })();
    return () => { alive = false; if (timer) clearInterval(timer); };
  }, [sport, title]);
  return { match, state };
}

const Card = ({ color }: { color: "yellow" | "red" }) => <span className={`inline-block h-3 w-2 rounded-[2px] ${color === "yellow" ? "bg-yellow-400" : "bg-red-500"}`} />;

export function Scoreboard({ m, compact = false }: { m: Match; compact?: boolean }) {
  const TeamHead = ({ t }: { t: Team }) => (
    <div className="flex min-w-0 flex-1 items-center gap-2" >
      {t.logo ? <img src={t.logo} alt="" className={compact ? "size-7 object-contain" : "size-10 object-contain"} /> : <div className={compact ? "size-7 rounded-full bg-muted" : "size-10 rounded-full bg-muted"} />}
      <div className="min-w-0"><div className="truncate text-xs font-medium">{t.name}</div>{t.record && !compact && <div className="text-[10px] text-muted-foreground">{t.record}</div>}</div>
    </div>
  );
  return (
    <div className={compact ? "px-1 py-1.5" : "p-3"}>
      {!compact && <div className="mb-2 text-center text-[11px] uppercase tracking-wide text-muted-foreground">{m.leagueName}</div>}
      <div className="flex items-center gap-2">
        <TeamHead t={m.home} />
        <div className="text-center">
          <div className={`font-bold tabular-nums ${compact ? "text-lg" : "text-2xl"}`}>{m.home.score || "–"} : {m.away.score || "–"}</div>
          <div className={`text-[11px] ${m.live ? "text-emerald-400" : "text-muted-foreground"}`}>{m.live && m.clock ? m.clock : m.status}{compact ? ` · ${m.leagueName}` : ""}</div>
        </div>
        <div className="flex min-w-0 flex-1 justify-end"><div className="flex min-w-0 items-center gap-2 text-right"><div className="min-w-0 truncate text-xs font-medium">{m.away.name}</div>{m.away.logo ? <img src={m.away.logo} alt="" className={compact ? "size-7 object-contain" : "size-10 object-contain"} /> : <div className="size-7 rounded-full bg-muted" />}</div></div>
      </div>
    </div>
  );
}

function Lineup({ team }: { team: Team }) {
  const starters = team.players.filter((p) => p.starter), bench = team.players.filter((p) => !p.starter && (p.subIn || p.stats.length));
  const Row = ({ p }: { p: Player }) => (
    <div className="flex items-center gap-1.5 py-0.5 text-xs">
      <span className="w-5 text-right text-muted-foreground">{p.jersey}</span>
      <span className="w-6 text-[10px] text-muted-foreground">{p.pos}</span>
      <span className={`min-w-0 flex-1 truncate ${p.subOut ? "text-muted-foreground" : ""}`}>{p.name}</span>
      <span className="flex items-center gap-0.5">
        {Array.from({ length: p.goals }).map((_, i) => <span key={i} title="Gol">⚽︎</span>)}
        {p.yellow > 0 && <Card color="yellow" />}{p.red > 0 && <Card color="red" />}
        {p.subOut && <ArrowDownLeft className="size-3 text-red-400" />}{p.subIn && <ArrowUpRight className="size-3 text-emerald-400" />}
      </span>
    </div>
  );
  return (
    <div className="min-w-0">
      <div className="mb-1 flex items-center justify-between text-xs font-semibold"><span className="truncate">{team.name}</span>{team.formation && <Badge variant="outline">{team.formation}</Badge>}</div>
      {starters.map((p) => <Row key={p.name + p.jersey} p={p} />)}
      {bench.length > 0 && <div className="mt-1 border-t pt-1 text-[10px] uppercase tracking-wide text-muted-foreground">Cambios</div>}
      {bench.map((p) => <Row key={p.name + p.jersey} p={p} />)}
    </div>
  );
}

export interface ExtraTab { key: string; label: ReactNode; node: ReactNode; scroll?: boolean }

/** Pestañas: las extra (Programa, Canales…) más las del partido cuando lo hay. */
export function MatchTabs({ m, state, before = [], after = [], fit, value, onChange }: {
  m: Match | null; state: MatchState; before?: ExtraTab[]; after?: ExtraTab[]; fit: "height" | "width"; value: string; onChange: (k: string) => void;
}) {
  const matchTabs: ExtraTab[] = [];
  if (m) {
    const hasFormation = m.home.players.some((p) => p.starter) && m.away.players.some((p) => p.starter);
    if (hasFormation) matchTabs.push({ key: "pitch", label: "Campo", scroll: fit === "width", node: <div className={fit === "height" ? "h-full p-1" : "p-1"}><Pitch home={m.home} away={m.away} fit={fit} /></div> });
    if (m.events.length) matchTabs.push({ key: "events", label: "Eventos", scroll: true, node: (
      <div className="space-y-1.5 p-3">
        {[...m.events].reverse().map((e, i) => (
          <div key={i} className="flex items-start gap-2 text-xs">
            <span className="w-9 shrink-0 text-right tabular-nums text-muted-foreground">{e.minute}</span>
            <span className="w-4 shrink-0 text-center">{e.type === "goal" ? "⚽︎" : e.type === "yellow" ? <Card color="yellow" /> : e.type === "red" ? <Card color="red" /> : e.type === "sub" ? "⇄" : "•"}</span>
            <span className="min-w-0 flex-1">{e.text}</span>
          </div>
        ))}
      </div>) });
    if (m.home.players.length || m.away.players.length) matchTabs.push({ key: "lineups", label: "Lista", scroll: true, node: <div className="grid grid-cols-2 gap-3 p-3"><Lineup team={m.home} /><Lineup team={m.away} /></div> });
    if (m.standings.length) matchTabs.push({ key: "standings", label: "Clasificación", scroll: true, node: (
      <table className="w-full text-xs">
        <thead className="sticky top-0 bg-background text-[10px] uppercase text-muted-foreground"><tr><th className="w-6 py-1 pl-2 text-left">#</th><th className="text-left">Equipo</th><th>PJ</th><th>G</th><th>E</th><th>P</th><th>DG</th><th className="pr-2">Pts</th></tr></thead>
        <tbody>
          {m.standings.map((r) => (
            <tr key={r.team} className={`border-t ${r.current ? "bg-primary/15 font-semibold" : ""}`}>
              <td className="py-1 pl-2">{r.rank}</td><td className="max-w-[160px] py-1"><div className="flex items-center gap-1.5">{r.logo ? <img src={r.logo} alt="" className="size-4 shrink-0 object-contain" loading="lazy" /> : <div className="size-4 shrink-0 rounded-full bg-muted" />}<span className="truncate">{r.team}</span></div></td>
              <td className="text-center">{r.played}</td><td className="text-center">{r.won}</td><td className="text-center">{r.drawn}</td><td className="text-center">{r.lost}</td><td className="text-center">{r.gd}</td><td className="pr-2 text-center font-semibold">{r.points}</td>
            </tr>
          ))}
        </tbody>
      </table>) });
    if (m.box.length) matchTabs.push({ key: "box", label: "Estadísticas", scroll: true, node: (
      <div className="p-3">{m.box.map((t) => (
        <div key={t.name} className="mb-4">
          <div className="mb-1 text-xs font-semibold">{t.name}</div>
          <table className="w-full text-[11px]">
            <thead className="text-[10px] uppercase text-muted-foreground"><tr><th className="text-left">Jugador</th>{t.labels.map((l) => <th key={l}>{l}</th>)}</tr></thead>
            <tbody>{t.rows.map((r) => <tr key={r.name} className="border-t"><td className="max-w-[120px] truncate py-0.5">{r.name}</td>{r.stats.map((v, i) => <td key={i} className="text-center tabular-nums">{v}</td>)}</tr>)}</tbody>
          </table>
        </div>))}</div>) });
  }
  const tabs = [...before, ...matchTabs, ...after];
  const cur = tabs.find((t) => t.key === value) ?? tabs[0];
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-1 border-b px-2 py-1.5">
        {tabs.map((t) => <Badge key={t.key} variant={cur?.key === t.key ? "default" : "outline"} className="cursor-pointer" onClick={() => onChange(t.key)}>{t.label}</Badge>)}
        {state === "searching" && <span className="ml-1 text-[11px] text-muted-foreground">Buscando partido…</span>}
        {state === "none" && <span className="ml-1 text-[11px] text-muted-foreground">Sin datos del partido</span>}
      </div>
      <div className={`min-h-0 flex-1 ${cur?.scroll === false ? "overflow-hidden" : "overflow-y-auto"}`}>{cur?.node}</div>
    </div>
  );
}
