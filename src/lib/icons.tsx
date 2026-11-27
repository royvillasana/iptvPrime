// Iconos vectoriales para tipos y categorías: lucide para deportes y géneros, banderas SVG locales (flag-icons) para países.
import type { ReactNode } from "react";
import {
  Axe, Baby, Bike, Bomb, BookOpen, Castle, Clapperboard, CarFront, Compass, Crosshair, Drama, Film, Fingerprint, Flame, Ghost, Globe, Goal,
  Guitar, Heart, LandPlot, Laugh, Medal, Music, Palette, Repeat, Rocket, Scroll, Search, Shield, Skull, Snowflake, Sparkles, Swords, Target,
  Trophy, Tv, UserRound, Users, Video, Volleyball, WandSparkles, type LucideIcon,
} from "lucide-react";

const SPORT: Record<string, LucideIcon> = {
  "Deportes": Trophy, "Fútbol": Goal, "Fútbol americano": Shield, "Béisbol": Target, "Básquet": Volleyball, "Tenis": Crosshair,
  "Motor": CarFront, "Golf": LandPlot, "Combate": Swords, "Hockey": Snowflake, "Ciclismo": Bike, "Rugby": Axe, "Cricket": Medal,
};
const ISO: Record<string, string> = {
  "España": "es", "Estados Unidos": "us", "Reino Unido": "gb", "México": "mx", "Argentina": "ar", "Colombia": "co", "Chile": "cl", "Perú": "pe",
  "Venezuela": "ve", "Ecuador": "ec", "Uruguay": "uy", "Paraguay": "py", "Bolivia": "bo", "Costa Rica": "cr", "Panamá": "pa", "República Dominicana": "do",
  "Puerto Rico": "pr", "Cuba": "cu", "Guatemala": "gt", "Honduras": "hn", "El Salvador": "sv", "Nicaragua": "ni", "Brasil": "br", "Portugal": "pt",
  "Francia": "fr", "Italia": "it", "Alemania": "de", "Países Bajos": "nl", "Bélgica": "be", "Suiza": "ch", "Canadá": "ca", "India": "in", "Turquía": "tr",
  "Grecia": "gr", "Polonia": "pl", "Rumanía": "ro", "Rusia": "ru", "Australia": "au", "Inglés": "gb",
};
const GENRE: [RegExp, LucideIcon][] = [
  [/acci|action/i, Flame], [/thriller|suspens/i, Fingerprint], [/drama/i, Drama], [/comed/i, Laugh], [/romance|romant/i, Heart], [/horror|terror/i, Ghost],
  [/famil|kids|infantil|niñ/i, Baby], [/fantas/i, WandSparkles], [/sci|ciencia|ficci/i, Rocket], [/document/i, Video], [/realidad|reality/i, Tv],
  [/anim|dibujo/i, Palette], [/crime|crimen|polic/i, Skull], [/myster|misterio/i, Search], [/war|guerra|bélic/i, Bomb], [/western/i, Compass],
  [/music/i, Music], [/histor/i, Scroll], [/aventur|adventure/i, Compass], [/deporte|sport/i, Trophy], [/biograf/i, UserRound], [/novela/i, Users],
  [/anime/i, Sparkles], [/medieval|epic/i, Castle], [/libro|book/i, BookOpen], [/concert|concierto/i, Guitar],
];
const LANG: [RegExp, string][] = [[/^españa|^es\b|^spanish|latino/i, "es"], [/^english|^en\b|^uk\b/i, "gb"], [/^us\b/i, "us"], [/^fr/i, "fr"], [/^it/i, "it"], [/^de\b|^german/i, "de"], [/^pt/i, "pt"], [/^br/i, "br"]];

export function Flag({ code, className = "" }: { code: string; className?: string }) {
  return <span className={`fi fi-${code} rounded-sm ${className}`} style={{ width: 20, height: 15 }} />;
}

export function sportIcon(name: string): ReactNode {
  const I = SPORT[name] ?? Medal;
  return <I className="size-4" />;
}
export function countryIcon(name: string): ReactNode {
  const code = ISO[name];
  if (code) return <Flag code={code} />;
  return name === "24/7" ? <Repeat className="size-4" /> : <Globe className="size-4" />;
}
export function genreIcon(name: string): ReactNode {
  const [, main = ""] = name.split(/\s[-:|]\s/);
  const G = GENRE.find(([re]) => re.test(main || name))?.[1];
  if (G) return <G className="size-4" />;
  const lang = LANG.find(([re]) => re.test(name))?.[1];
  return lang ? <Flag code={lang} /> : <Clapperboard className="size-4" />;
}
export const AllIcon = Film;
