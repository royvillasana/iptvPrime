import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { favs, useFavs } from "@/lib/favs";
import type { FavItem } from "@/lib/api";
import { Check, Pencil, Plus, Star, Trash2 } from "lucide-react";

/** Botón estrella: abre el diálogo "Guardar en…" para un canal, película o serie. */
export function FavButton({ item, size = "icon", className = "" }: { item: FavItem; size?: "icon" | "sm"; className?: string }) {
  useFavs();
  const [open, setOpen] = useState(false);
  const on = favs.has(item);
  return (
    <>
      <Button size={size} variant={on ? "default" : "secondary"} className={className} title={on ? "En tus listas" : "Guardar en una lista"}
        onClick={(e) => { e.stopPropagation(); setOpen(true); }}>
        <Star className={on ? "fill-current" : ""} />{size === "sm" && (on ? " Guardado" : " Guardar")}
      </Button>
      {open && <SaveToListDialog item={item} onClose={() => setOpen(false)} />}
    </>
  );
}

export function SaveToListDialog({ item, onClose }: { item: FavItem; onClose: () => void }) {
  const lists = useFavs();
  const [name, setName] = useState("");
  const mine = new Set(favs.listsOf(item));
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md" onClick={(e) => e.stopPropagation()}>
        <DialogHeader>
          <DialogTitle>Guardar en…</DialogTitle>
          <DialogDescription className="truncate">{item.name}</DialogDescription>
        </DialogHeader>
        <div className="divide-y rounded-md border">
          {lists.map((l) => {
            const on = mine.has(l.id);
            return (
              <div key={l.id} onClick={() => favs.toggle(l.id, item, !on)} className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-accent">
                <span className={`flex size-5 items-center justify-center rounded border ${on ? "bg-primary text-primary-foreground" : ""}`}>{on && <Check className="size-3.5" />}</span>
                <span className="flex-1 truncate">{l.name}</span>
                <span className="text-xs text-muted-foreground">{l.items.length}</span>
              </div>
            );
          })}
        </div>
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (name.trim()) { favs.create(name).then(() => setName("")); } }}>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Nueva lista…" />
          <Button type="submit" variant="secondary" disabled={!name.trim()}><Plus /> Crear</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ManageListsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const lists = useFavs();
  const [editing, setEditing] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [newName, setNewName] = useState("");
  const [confirmId, setConfirmId] = useState<string | null>(null);
  useEffect(() => { if (!open) { setEditing(null); setConfirmId(null); } }, [open]);
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Mis listas</DialogTitle>
          <DialogDescription>Crea, renombra o elimina tus listas de favoritos.</DialogDescription>
        </DialogHeader>
        <div className="divide-y rounded-md border">
          {lists.map((l) => (
            <div key={l.id} className="flex items-center gap-2 px-3 py-2">
              {editing === l.id ? (
                <form className="flex flex-1 gap-2" onSubmit={(e) => { e.preventDefault(); favs.rename(l.id, name).then(() => setEditing(null)); }}>
                  <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
                  <Button type="submit" size="icon" variant="secondary"><Check /></Button>
                </form>
              ) : (
                <>
                  <Star className="size-4 text-yellow-400" />
                  <span className="flex-1 truncate">{l.name}</span>
                  <span className="text-xs text-muted-foreground">{l.items.length}</span>
                  <Button size="icon" variant="ghost" title="Renombrar" onClick={() => { setEditing(l.id); setName(l.name); }}><Pencil /></Button>
                  {confirmId === l.id ? (
                    <>
                      <Button size="sm" variant="destructive" onClick={() => { favs.remove(l.id); setConfirmId(null); }}>Eliminar</Button>
                      <Button size="sm" variant="ghost" onClick={() => setConfirmId(null)}>No</Button>
                    </>
                  ) : (
                    <Button size="icon" variant="ghost" title="Eliminar" disabled={lists.length <= 1} onClick={() => setConfirmId(l.id)}><Trash2 /></Button>
                  )}
                </>
              )}
            </div>
          ))}
        </div>
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (newName.trim()) favs.create(newName).then(() => setNewName("")); }}>
          <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Nueva lista…" />
          <Button type="submit" variant="secondary" disabled={!newName.trim()}><Plus /> Crear</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
