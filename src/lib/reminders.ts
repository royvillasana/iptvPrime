// Recordatorios de programas futuros ("Recordar"): un solo origen para toda la app, como favoritos.
import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, type Programme, type Reminder } from "./api";
import { isPermissionGranted, requestPermission } from "@tauri-apps/plugin-notification";

/// Pide permiso de notificaciones de macOS la primera vez que se guarda un recordatorio (en el mock no existe el plugin).
async function ensureNotifications() {
  try { if (!(await isPermissionGranted())) await requestPermission(); } catch { /* sin plugin (mock) o sin permiso: el aviso simplemente no se muestra */ }
}

let items: Reminder[] = [];
let loaded = false;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
const set = (l: Reminder[]) => { items = l; loaded = true; emit(); };

export const reminderId = (channelUrl: string, start: number) => `${channelUrl}|${start}`;

export const reminders = {
  load: async () => { if (!loaded) set(await api.remindersList()); return items; },
  reload: async () => set(await api.remindersList()),
  has: (channelUrl: string, start: number) => items.some((r) => r.id === reminderId(channelUrl, start)),
  toggle: async (ch: { url: string; name: string; logo: string }, p: Programme) => {
    const id = reminderId(ch.url, p.start);
    if (items.some((r) => r.id === id)) set(await api.remindersRemove(id));
    else { await ensureNotifications(); set(await api.remindersSet({ id, channelUrl: ch.url, channelName: ch.name, logo: ch.logo, title: p.title, start: p.start, stop: p.stop, notified: false })); }
  },
  remove: async (id: string) => set(await api.remindersRemove(id)),
};

export function useReminders() {
  const [, force] = useState(0);
  useEffect(() => {
    const f = () => force((x) => x + 1);
    subs.add(f); reminders.load();
    const un = listen("reminders-updated", () => reminders.reload());
    return () => { subs.delete(f); un.then((x) => x()); };
  }, []);
  return items;
}
