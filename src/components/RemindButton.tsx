// Botón "Recordar" de un programa futuro: campana que alterna el recordatorio (aviso nativo 5 min antes).
import { Bell, BellRing } from "lucide-react";
import { Button } from "@/components/ui/button";
import { reminders, useReminders } from "@/lib/reminders";
import type { Programme } from "@/lib/api";

export function RemindButton({ ch, p, size = "icon", label }: { ch: { url: string; name: string; logo: string }; p: Programme; size?: "icon" | "sm" | "lg"; label?: boolean }) {
  useReminders();
  if (p.start <= Date.now()) return null;
  const on = reminders.has(ch.url, p.start);
  return (
    <Button size={size === "icon" ? "icon" : size} variant={on ? "default" : "secondary"} className={size === "icon" ? "size-7" : ""}
      title={on ? "Quitar recordatorio" : "Recordar: aviso 5 minutos antes de empezar"}
      onClick={(e) => { e.stopPropagation(); reminders.toggle(ch, p); }}>
      {on ? <BellRing /> : <Bell />}{label && (on ? " Te avisaré" : " Recordar")}
    </Button>
  );
}
