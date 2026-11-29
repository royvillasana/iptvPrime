// Avisos contextuales de una línea para las tarjetas (idea tomada de los "callouts" de Netflix):
// "Empieza en 12 min", "Recién empezado", "Termina en 8 min", "Nuevo".

export interface Callout { text: string; tone: "soon" | "fresh" | "ending" | "new" | "resume" }

/// Para un programa de la guía según la hora actual (ms).
export function liveCallout(p: { start: number; stop: number } | null | undefined, now = Date.now()): Callout | null {
  if (!p) return null;
  if (p.start > now) {
    const m = Math.ceil((p.start - now) / 60_000);
    return m <= 60 ? { text: m <= 1 ? "Empieza ahora" : `Empieza en ${m} min`, tone: "soon" } : null;
  }
  if (now < p.stop) {
    const since = (now - p.start) / 60_000;
    const left = Math.ceil((p.stop - now) / 60_000);
    if (since < 10) return { text: "Recién empezado", tone: "fresh" };
    if (left <= 20) return { text: `Termina en ${left} min`, tone: "ending" };
  }
  return null;
}

/// Título añadido en los últimos `days` días (`added` en segundos Unix, como lo dan las listas Xtream).
export function newCallout(added: number, days = 7, now = Date.now()): Callout | null {
  return added > 0 && now - added * 1000 < days * 86_400_000 ? { text: "Nuevo", tone: "new" } : null;
}

export const calloutClass = (c: Callout) => ({
  soon: "bg-sky-500/20 text-sky-300",
  fresh: "bg-emerald-500/20 text-emerald-300",
  ending: "bg-amber-500/20 text-amber-300",
  new: "bg-red-600/80 text-white",
  resume: "bg-white/15 text-white",
})[c.tone];
