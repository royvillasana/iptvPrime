// Detección del partido en curso a partir del título del programa y datos en vivo de ESPN.
import { api } from "./api";

type Raw = Record<string, unknown>;
const s = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const arr = (v: unknown) => (Array.isArray(v) ? (v as Raw[]) : []);
const obj = (v: unknown) => ((v && typeof v === "object" && !Array.isArray(v)) ? (v as Raw) : {});

export interface Team { name: string; abbr: string; logo: string; score: string; home: boolean; record: string; formation: string; players: Player[] }
export interface Player { name: string; jersey: string; pos: string; starter: boolean; place: number; goals: number; yellow: number; red: number; subIn: boolean; subOut: boolean; stats: string[] }
export interface MatchEvent { minute: string; type: "goal" | "yellow" | "red" | "sub" | "other"; team: string; text: string; scoring: boolean }
export interface Standing { rank: string; team: string; logo: string; played: string; won: string; drawn: string; lost: string; gd: string; points: string; current: boolean }
export interface BoxTeam { name: string; labels: string[]; rows: { name: string; stats: string[] }[] }
export interface Match {
  id: string; sport: string; league: string; leagueName: string; status: string; clock: string; live: boolean;
  home: Team; away: Team; events: MatchEvent[]; standings: Standing[]; standingsTitle: string; box: BoxTeam[];
}

const SPORT_MAP: Record<string, string> = {
  "Fútbol": "soccer", "Básquet": "basketball", "Béisbol": "baseball", "Fútbol americano": "football", "Hockey": "hockey",
  "Tenis": "tennis", "Combate": "mma", "Motor": "racing",
};
// ligas para deportes sin resumen global
const LEAGUES: Record<string, string[]> = {
  basketball: ["nba", "wnba", "mens-college-basketball"], football: ["nfl", "college-football"], racing: ["f1"],
};
// ligas principales por deporte para buscar en ayer/hoy/mañana cuando el título no dice la liga
const TOP: Record<string, string[]> = {
  soccer: ["esp.1", "uefa.champions", "uefa.europa", "eng.1", "ita.1", "ger.1", "fra.1", "mex.1", "arg.1", "usa.1", "esp.2", "por.1", "ned.1", "uefa.europa.conf", "conmebol.libertadores"],
  basketball: ["nba"], baseball: ["mlb"], football: ["nfl"], hockey: ["nhl"], tennis: ["atp", "wta"], mma: ["ufc"], racing: ["f1"],
};
// pistas de liga en el título del programa
const HINTS: [RegExp, string, string][] = [
  [/laliga 2|segunda divisi|hypermotion/i, "soccer", "esp.2"], [/laliga|la liga|liga ea/i, "soccer", "esp.1"], [/copa del rey/i, "soccer", "esp.copa_del_rey"],
  [/champions|liga de campeones/i, "soccer", "uefa.champions"], [/europa league|liga europa/i, "soccer", "uefa.europa"], [/conference/i, "soccer", "uefa.europa.conf"],
  [/premier league|premier/i, "soccer", "eng.1"], [/championship/i, "soccer", "eng.2"], [/fa cup/i, "soccer", "eng.fa"], [/carabao|efl cup/i, "soccer", "eng.league_cup"],
  [/bundesliga 2|2\. bundesliga/i, "soccer", "ger.2"], [/bundesliga/i, "soccer", "ger.1"], [/serie a|calcio/i, "soccer", "ita.1"], [/ligue 1/i, "soccer", "fra.1"],
  [/eredivisie/i, "soccer", "ned.1"], [/primeira liga|liga portugal/i, "soccer", "por.1"], [/\bmls\b/i, "soccer", "usa.1"], [/liga mx|liga bbva/i, "soccer", "mex.1"],
  [/libertadores/i, "soccer", "conmebol.libertadores"], [/sudamericana/i, "soccer", "conmebol.sudamericana"], [/brasileir/i, "soccer", "bra.1"], [/liga profesional|primera división argentina/i, "soccer", "arg.1"],
  [/mundial|world cup/i, "soccer", "fifa.world"], [/eurocopa|euro 20/i, "soccer", "uefa.euro"], [/nations league/i, "soccer", "uefa.nations"], [/super lig|süper lig/i, "soccer", "tur.1"],
  [/\bnba\b/i, "basketball", "nba"], [/\bwnba\b/i, "basketball", "wnba"], [/\bnfl\b/i, "football", "nfl"], [/\bnhl\b/i, "hockey", "nhl"], [/\bmlb\b/i, "baseball", "mlb"],
  [/\bf1\b|fórmula 1|formula 1/i, "racing", "f1"], [/\bufc\b/i, "mma", "ufc"], [/\batp\b/i, "tennis", "atp"], [/\bwta\b/i, "tennis", "wta"],
];
const ymd = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, "");
/** fechas YYYYMMDD desde `back` días atrás hasta `fwd` días adelante (ESPN solo acepta una fecha por llamada) */
const dates = (back: number, fwd: number) => Array.from({ length: back + fwd + 1 }, (_, i) => ymd(new Date(Date.now() + (i - back) * 86_400_000)));
const STOP = new Set(["cf", "fc", "cd", "ud", "sd", "ca", "de", "del", "la", "el", "los", "las", "club", "the", "u17", "u19", "u20", "u21", "u23", "w", "women", "femenino", "sc", "ac", "as", "ss", "afc", "bk", "rc", "rcd", "sv", "vfb", "vfl", "tsg", "bsc", "fsv", "1", "04", "05", "09"]);
const ALIAS: Record<string, string> = { "atletico": "atletico", "atleti": "atletico", "athletic": "athletic", "espanyol": "espanyol", "man": "manchester", "utd": "united", "inter": "inter", "psg": "parissaintgermain", "barca": "barcelona", "nottm": "nottingham", "forest": "nottingham", "spurs": "tottenham", "wolves": "wolverhampton", "sevilla": "sevilla", "betis": "betis" };

export const fold = (t: string) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const tokens = (name: string) => fold(name).replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((t) => t && !STOP.has(t)).map((t) => ALIAS[t] ?? t);
function similarity(a: string, b: string) {
  const ta = new Set(tokens(a)), tb = new Set(tokens(b));
  if (!ta.size || !tb.size) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t) || [...tb].some((x) => x.length > 3 && (x.startsWith(t) || t.startsWith(x)))) inter++;
  return inter / Math.min(ta.size, tb.size);
}

/** "Jornada 13: Rayo - Valencia · LALIGA" → ["Rayo", "Valencia"] */
export function parseTeams(title: string): [string, string] | null {
  for (const seg of title.split(/[·|]/)) {
    const m = /^(.*?)\s+(?:-|–|—|vs\.?|v|x|at|@)\s+(.*?)$/i.exec(seg.replace(/^[^:]*:\s*/, "").replace(/\s+T\d{2}\/\d{2}.*$/, "").trim());
    if (m && m[1].length > 1 && m[2].length > 1 && !/^\d/.test(m[1])) return [m[1].trim(), m[2].replace(/\s+-\s+.*$/, "").trim()];
  }
  return null;
}

type Found = { league: string; leagueName: string; leagueLogo: string; ev: Raw };

/** Partidos de unas ligas concretas en varios días (una llamada por liga y día, en paralelo). */
async function leagueEvents(sport: string, leagues: string[], days: string[]): Promise<Found[]> {
  const out: Found[] = [];
  await Promise.all(leagues.flatMap((lg) => days.map(async (d) => {
    try {
      const r = await api.espn("site", `apis/site/v2/sports/${sport}/${lg}/scoreboard`, `dates=${d}`);
      const l0 = obj(arr(r.leagues)[0]);
      for (const ev of arr(r.events)) out.push({ league: lg, leagueName: s(l0.name) || lg, leagueLogo: s(obj(arr(l0.logos)[0]).href), ev });
    } catch { /* liga sin datos */ }
  })));
  return out;
}

/** Partidos de hoy de todas las ligas del deporte (una sola llamada). */
async function todaysEvents(sport: string): Promise<Found[]> {
  if (LEAGUES[sport]) return leagueEvents(sport, LEAGUES[sport], dates(0, 0));
  const out: Found[] = [];
  const r = await api.espn("web", "apis/v2/scoreboard/header", `sport=${sport}`);
  for (const lg of arr(obj(arr(r.sports)[0]).leagues)) for (const ev of arr(lg.events)) out.push({ league: s(lg.slug), leagueName: s(lg.name), leagueLogo: "", ev });
  return out;
}

function competitorsOf(ev: Raw): Raw[] {
  return arr(ev.competitors).length ? arr(ev.competitors) : arr(obj(arr(ev.competitions)[0]).competitors);
}
const teamName = (c: Raw) => s(c.displayName) || s(obj(c.team).displayName) || s(c.name);

/** Equipo tal como viene en el marcador de ESPN (ambas APIs). */
export interface TeamLite { name: string; abbr: string; logo: string; score: string; home: boolean }
const teamLite = (c: Raw): TeamLite => ({ name: teamName(c), abbr: s(c.abbreviation) || s(obj(c.team).abbreviation), logo: s(c.logo) || s(obj(c.team).logo) || s(obj(arr(obj(c.team).logos)[0]).href), score: s(c.score), home: s(c.homeAway) === "home" });

/** Partido encontrado: identificación para la ficha completa y datos del marcador para la portada. */
export interface EventInfo {
  sport: string; league: string; leagueName: string; leagueLogo: string; id: string;
  home: TeamLite; away: TeamLite; state: "pre" | "in" | "post"; clock: string; detail: string; date: number;
}

/** Busca el partido del programa actual. Devuelve {sport, league, id} o null. */
// la API web trae status como texto ("in"); la de site, como objeto con type.state
const evStatus = (ev: Raw) => (typeof ev.status === "string" ? ev.status : "") || s(obj(obj(obj(arr(ev.competitions)[0]).status).type).state) || s(obj(obj(ev.status).type).state);

export async function findEvent(sportLabel: string, title: string): Promise<EventInfo | null> {
  const teams = parseTeams(title);
  if (!teams) return null;
  type Best = EventInfo & { score: number };
  let best: Best | null = null;
  const consider = (sport: string, evs: Found[]) => {
    for (const { league, leagueName, leagueLogo, ev } of evs) {
      const c = competitorsOf(ev);
      if (c.length < 2) continue;
      const [n1, n2] = [teamName(c[0]), teamName(c[1])];
      let score = Math.max(similarity(teams[0], n1) + similarity(teams[1], n2), similarity(teams[0], n2) + similarity(teams[1], n1));
      if (score < 1.2) continue;
      // preferencia: en juego > más cercano en el tiempo
      const st = evStatus(ev);
      if (st === "in") score += 0.5;
      const dist = Math.abs(Date.parse(s(ev.date)) - Date.now()) / 3_600_000;
      score -= Math.min(0.4, dist / 100);
      if (!best || score > best.score) {
        const t = c.map(teamLite);
        const status = obj(obj(arr(ev.competitions)[0]).status);
        best = {
          score, sport, league, leagueName, leagueLogo, id: s(ev.id),
          home: t.find((x) => x.home) ?? t[0], away: t.find((x) => !x.home) ?? t[1],
          state: st === "in" ? "in" : st === "post" ? "post" : "pre", clock: s(status.displayClock) || s(ev.clock), detail: s(obj(status.type).detail) || s(ev.summary), date: Date.parse(s(ev.date)) || 0,
        };
      }
    }
  };
  // 1) liga deducida del título: últimos 7 días (repeticiones) y mañana
  const hint = HINTS.find(([re]) => re.test(title));
  if (hint) consider(hint[1], await leagueEvents(hint[1], [hint[2]], dates(7, 1)));
  if (best && (best as Best).score >= 1.9) return best;
  // 2) todos los partidos de hoy del deporte
  const sports = hint ? [hint[1]] : SPORT_MAP[sportLabel] ? [SPORT_MAP[sportLabel]] : ["soccer", "basketball", "baseball", "football", "hockey"];
  for (const sport of sports) {
    try { consider(sport, await todaysEvents(sport)); } catch { /* sin datos */ }
    if (best && (best as Best).score >= 1.9) return best;
  }
  // 3) ligas principales del deporte en los últimos 3 días (repeticiones y diferidos)
  for (const sport of sports.slice(0, 1)) consider(sport, await leagueEvents(sport, (TOP[sport] ?? []).slice(0, 8), dates(3, 0)));
  return best;
}

export async function loadMatch(sport: string, league: string, leagueName: string, id: string): Promise<Match> {
  const r = await api.espn("site", `apis/site/v2/sports/${sport}/${league}/summary`, `event=${id}`);
  const header = obj(r.header);
  const comp = obj(arr(header.competitions)[0]);
  const status = obj(comp.status);
  const st = obj(status.type);
  const comps = arr(comp.competitors);
  const mkTeam = (c: Raw): Team => ({
    name: s(obj(c.team).displayName) || s(obj(c.team).name), abbr: s(obj(c.team).abbreviation), logo: s(obj(c.team).logo) || s(obj(arr(obj(c.team).logos)[0]).href),
    score: s(c.score), home: s(c.homeAway) === "home", record: s(obj(arr(c.record)[0]).displayValue) || s(obj(arr(c.record)[0]).summary), formation: "", players: [],
  });
  const home = mkTeam(comps.find((c) => s(c.homeAway) === "home") ?? comps[0] ?? {});
  const away = mkTeam(comps.find((c) => s(c.homeAway) === "away") ?? comps[1] ?? {});

  // eventos clave (fútbol)
  const events: MatchEvent[] = arr(r.keyEvents).map((k) => {
    const t = fold(s(obj(k.type).text));
    const type: MatchEvent["type"] = t.includes("goal") ? "goal" : t.includes("yellow") ? "yellow" : t.includes("red") ? "red" : t.includes("substitution") ? "sub" : "other";
    return { minute: s(obj(k.clock).displayValue), type, team: s(obj(k.team).displayName), text: s(k.text) || s(k.shortText), scoring: !!k.scoringPlay };
  }).filter((e) => e.type !== "other" || e.scoring);
  // jugadas de anotación (otros deportes)
  if (!events.length) for (const p of arr(r.scoringPlays)) events.push({ minute: `${s(obj(p.period).number) ? "P" + s(obj(p.period).number) + " " : ""}${s(obj(p.clock).displayValue)}`, type: "goal", team: s(obj(p.team).displayName), text: s(p.text), scoring: true });

  // alineaciones (fútbol)
  arr(r.rosters).forEach((ro, idx) => {
    const tn = s(obj(ro.team).displayName);
    const sh = similarity(tn, home.name), sa = similarity(tn, away.name);
    // por nombre; si empatan (o no hay nombre), por orden: ESPN lista primero al local
    const team = sh > sa ? home : sa > sh ? away : idx === 0 ? home : away;
    team.formation = s(ro.formation);
    team.players = arr(ro.roster).map((p) => {
      const name = s(obj(p.athlete).displayName);
      const mine = events.filter((e) => e.text.startsWith(name + " ") || e.text === name);
      return {
        name, jersey: s(p.jersey), pos: s(obj(p.position).abbreviation), starter: !!p.starter, place: Number(p.formationPlace) || 99,
        goals: mine.filter((e) => e.type === "goal" && !/own goal/i.test(e.text)).length, yellow: mine.filter((e) => e.type === "yellow").length, red: mine.filter((e) => e.type === "red").length,
        subIn: !!p.subbedIn, subOut: !!p.subbedOut, stats: [],
      };
    }).sort((a, b) => Number(b.starter) - Number(a.starter) || a.place - b.place);
  });

  // estadísticas de jugadores (otros deportes)
  const box: BoxTeam[] = [];
  for (const t of arr(obj(r.boxscore).players)) {
    const st0 = obj(arr(t.statistics)[0]);
    const labels = arr(st0.labels).map(s).slice(0, 6);
    const rows = arr(st0.athletes).filter((a) => !a.didNotPlay).slice(0, 14).map((a) => ({ name: s(obj(a.athlete).displayName), stats: arr(a.stats).map(s).slice(0, 6) }));
    if (rows.length) box.push({ name: s(obj(t.team).displayName), labels, rows });
  }

  // clasificación
  const standings: Standing[] = [];
  const groups = arr(obj(r.standings).groups);
  const stat = (e: Raw, n: string) => s(arr(e.stats).find((x) => s(x.name) === n)?.displayValue);
  for (const g of groups) for (const e of arr(obj(g.standings).entries)) {
    const team = s(e.team);
    standings.push({ rank: stat(e, "rank"), team, logo: s(obj(arr(e.logo)[0]).href), played: stat(e, "gamesPlayed"), won: stat(e, "wins"), drawn: stat(e, "ties"), lost: stat(e, "losses"), gd: stat(e, "pointDifferential"), points: stat(e, "points"), current: similarity(team, home.name) >= 1 || similarity(team, away.name) >= 1 });
  }
  standings.sort((a, b) => Number(a.rank) - Number(b.rank));

  return {
    id, sport, league, leagueName: s(obj(obj(header.league)).name) || leagueName, status: s(st.detail) || s(st.shortDetail), clock: s(status.displayClock),
    live: s(st.state) === "in", home, away, events, standings, standingsTitle: s(obj(r.standings).header), box,
  };
}


// ---------- imágenes de fondo (TheSportsDB) ----------
const SDB_SPORT: Record<string, string> = { soccer: "Soccer", basketball: "Basketball", cricket: "Cricket", racing: "Motorsport", football: "American Football", rugby: "Rugby", baseball: "Baseball", hockey: "Ice Hockey", tennis: "Tennis", golf: "Golf", mma: "Fighting" };
const fanartCache = new Map<string, Promise<string>>();

/// Imagen grande del equipo (fanart, estadio o banner) para usar de fondo; "" si no hay.
export function teamFanart(name: string, sport?: string): Promise<string> {
  const k = `${name}|${sport ?? ""}`;
  let p = fanartCache.get(k);
  if (!p) {
    p = api.sportsdbTeam(name).then((r) => {
      const teams = (r.teams as Record<string, string>[] | null) ?? [];
      const want = sport ? SDB_SPORT[sport] : undefined;
      const t = (want && teams.find((x) => x.strSport === want)) || teams[0];
      return t ? (t.strFanart1 || t.strStadiumThumb || t.strBanner || "") : "";
    }).catch(() => "");
    fanartCache.set(k, p);
  }
  return p;
}
