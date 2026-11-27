import type { Player, Team } from "@/lib/sports";

/** Reparte los titulares en líneas según la formación ("4-4-2" → portero + [4,4,2]). */
function rowsOf(team: Team): Player[][] {
  const starters = team.players.filter((p) => p.starter).sort((a, b) => a.place - b.place);
  const counts = team.formation.split("-").map((n) => parseInt(n, 10)).filter((n) => n > 0);
  const rows: Player[][] = [];
  let i = 0;
  if (starters.length) { rows.push([starters[0]]); i = 1; }
  for (const c of counts) { rows.push(starters.slice(i, i + c)); i += c; }
  if (i < starters.length) rows.push(starters.slice(i));
  return rows.filter((r) => r.length);
}

function Dot({ p, color }: { p: Player; color: string }) {
  return (
    <div className="flex flex-col items-center" style={{ width: "13%" }}>
      <div className="relative">
        <div className={`flex items-center justify-center rounded-full border-2 border-white/80 font-bold text-white shadow ${color}`} style={{ width: "2.1em", height: "2.1em", fontSize: "0.85em" }}>{p.jersey || "·"}</div>
        {p.goals > 0 && <span className="absolute -right-2 -top-1 flex items-center justify-center rounded-full bg-white leading-none text-black" style={{ width: "1.3em", height: "1.3em", fontSize: "0.7em" }} title="Gol">{p.goals > 1 ? p.goals : "⚽︎"}</span>}
        {(p.yellow > 0 || p.red > 0) && <span className={`absolute -left-1.5 -top-1 rounded-[2px] border border-black/30 ${p.red > 0 ? "bg-red-500" : "bg-yellow-400"}`} style={{ width: "0.7em", height: "1em" }} />}
        {p.subOut && <span className="absolute -bottom-1.5 -right-2 leading-none text-red-300" style={{ fontSize: "0.7em" }} title="Sustituido">▼</span>}
      </div>
      <div className="mt-0.5 w-full truncate text-center leading-tight text-white drop-shadow" style={{ fontSize: "0.7em" }}>{p.name.split(" ").slice(-1)[0]}</div>
    </div>
  );
}

/**
 * Cancha vertical con las alineaciones. `fit="height"` ocupa todo el alto disponible (junto al vídeo);
 * `fit="width"` ocupa todo el ancho (barra lateral). El tamaño del texto escala con el ancho de la cancha.
 */
export function Pitch({ home, away, fit }: { home: Team; away: Team; fit: "height" | "width" }) {
  const hr = rowsOf(home), ar = rowsOf(away);
  const place = (rows: Player[][], top: boolean) => rows.map((row, ri) => {
    const frac = rows.length > 1 ? ri / (rows.length - 1) : 0;
    const y = 9 + frac * 34; // de la portería (9 %) hacia el centro (43 %)
    return (
      <div key={ri} className="absolute left-0 right-0 flex justify-evenly" style={{ top: `${top ? y : 100 - y}%`, transform: "translateY(-50%)" }}>
        {row.map((p) => <Dot key={p.name + p.jersey} p={p} color={top ? "bg-blue-600" : "bg-red-600"} />)}
      </div>
    );
  });
  const Label = ({ t, cls }: { t: Team; cls: string }) => (
    <div className={`pointer-events-none absolute left-2 right-2 flex items-center justify-between text-white ${cls}`} style={{ fontSize: "0.75em" }}>
      <span className="flex min-w-0 items-center gap-1 font-semibold">{t.logo && <img src={t.logo} alt="" style={{ width: "1.4em", height: "1.4em" }} />}<span className="truncate">{t.name}</span></span>
      <span className="rounded bg-black/40 px-1">{t.formation}</span>
    </div>
  );
  return (
    <div className="flex h-full w-full items-center justify-center">
      <div className="relative overflow-hidden rounded-lg bg-emerald-700 [container-type:inline-size]"
        style={fit === "height" ? { height: "100%", aspectRatio: "3 / 4.4", maxWidth: "100%" } : { width: "100%", aspectRatio: "3 / 4.4" }}>
        <div className="absolute inset-0" style={{ fontSize: "clamp(8px, 4.2cqw, 16px)" }}>
          <svg viewBox="0 0 300 440" className="absolute inset-0 h-full w-full" preserveAspectRatio="none">
            <defs><pattern id="stripes" width="300" height="55" patternUnits="userSpaceOnUse"><rect width="300" height="27.5" fill="rgba(255,255,255,0.04)" /></pattern></defs>
            <rect width="300" height="440" fill="url(#stripes)" />
            <g fill="none" stroke="rgba(255,255,255,0.55)" strokeWidth="1.5">
              <rect x="8" y="8" width="284" height="424" />
              <line x1="8" y1="220" x2="292" y2="220" />
              <circle cx="150" cy="220" r="36" />
              <rect x="66" y="8" width="168" height="66" /><rect x="110" y="8" width="80" height="24" />
              <rect x="66" y="366" width="168" height="66" /><rect x="110" y="408" width="80" height="24" />
              <path d="M 118 74 A 36 36 0 0 0 182 74" /><path d="M 118 366 A 36 36 0 0 1 182 366" />
            </g>
            <circle cx="150" cy="220" r="2" fill="rgba(255,255,255,0.6)" /><circle cx="150" cy="52" r="2" fill="rgba(255,255,255,0.6)" /><circle cx="150" cy="388" r="2" fill="rgba(255,255,255,0.6)" />
          </svg>
          <Label t={home} cls="top-1" />
          <Label t={away} cls="bottom-1" />
          {place(hr, true)}
          {place(ar, false)}
        </div>
      </div>
    </div>
  );
}
