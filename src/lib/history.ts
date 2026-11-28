// Historial de reproducción compartido (seguir viendo, canales más vistos): un solo origen para toda la app.
import { useEffect, useState } from "react";
import { api, type HistItem, type PlayItem } from "./api";

let items: HistItem[] = [];
let loaded = false;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
const set = (l: HistItem[]) => { items = l; loaded = true; emit(); };

/// Identificador estable de un título vod: las series se agrupan (un solo "seguir viendo" por serie).
export const vodHistId = (p: PlayItem) =>
  p.sub?.kind === "series" ? `series:${p.sub.tmdbId || (p.title ?? "").split(" · ")[0]}` : `movie:${p.url ?? ""}`;

/// PlayItem sin funciones ni relacionados (para guardarlo en JSON).
const storable = (p: PlayItem): PlayItem => ({ ...p, resume: undefined, info: p.info ? { ...p.info, related: [] } : undefined });

export const history = {
  load: async () => { if (!loaded) set(await api.historyList().catch(() => [])); return items; },
  get: (kind: string, id: string) => items.find((i) => i.kind === kind && i.id === id),
  /// progreso de una película o episodio
  progress: async (p: PlayItem, position: number, duration: number) => {
    if (p.kind !== "vod" || !p.url) return;
    const kind = p.sub?.kind === "series" ? "series" : "movie";
    set(await api.historySet({
      kind, id: vodHistId(p), name: (p.title ?? "").split(" · ")[0], subtitle: kind === "series" ? (p.title ?? "").split(" · ").slice(1).join(" · ") : (p.subtitle ?? ""),
      poster: p.poster ?? "", updated: Date.now(), position, duration, plays: 0, seconds: 0, key: 0, play: storable(p),
    }));
  },
  /// un canal en directo abierto (plays+1) o tiempo visto acumulado
  live: async (ch: { key: number; name: string; url: string; logo: string; group: string }, seconds: number, opened: boolean) => {
    const prev = items.find((i) => i.kind === "live" && i.id === ch.url);
    set(await api.historySet({
      kind: "live", id: ch.url, name: ch.name, subtitle: ch.group, poster: ch.logo, updated: Date.now(), position: 0, duration: 0,
      plays: (prev?.plays ?? 0) + (opened ? 1 : 0), seconds: (prev?.seconds ?? 0) + seconds, key: ch.key, play: null,
    }));
  },
  remove: async (kind: string, id: string) => set(await api.historyRemove(kind, id)),
};

export function useHistory() {
  const [, force] = useState(0);
  useEffect(() => {
    const f = () => force((x) => x + 1);
    subs.add(f); history.load();
    return () => { subs.delete(f); };
  }, []);
  return items;
}
