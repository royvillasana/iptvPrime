// Estado compartido de las listas de favoritos (un solo origen para toda la app).
import { useEffect, useState } from "react";
import { api, type FavItem, type FavList } from "./api";

let lists: FavList[] = [];
let loaded = false;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
const set = (l: FavList[]) => { lists = l; loaded = true; emit(); };

export const favs = {
  load: async () => { if (!loaded) set(await api.favLists()); return lists; },
  reload: async () => set(await api.favLists()),
  create: async (name: string) => set(await api.favCreate(name)),
  rename: async (id: string, name: string) => set(await api.favRename(id, name)),
  remove: async (id: string) => set(await api.favDelete(id)),
  toggle: async (listId: string, item: FavItem, on: boolean) => set(await api.favSet(listId, item, on)),
  has: (item: { kind: string; id: string }) => lists.some((l) => l.items.some((i) => i.kind === item.kind && i.id === item.id)),
  listsOf: (item: { kind: string; id: string }) => lists.filter((l) => l.items.some((i) => i.kind === item.kind && i.id === item.id)).map((l) => l.id),
};

export function useFavs() {
  const [, force] = useState(0);
  useEffect(() => {
    const f = () => force((x) => x + 1);
    subs.add(f); favs.load();
    return () => { subs.delete(f); };
  }, []);
  return lists;
}
