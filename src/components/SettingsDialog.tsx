import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { Config } from "@/lib/api";

export function SettingsDialog({ open, onOpenChange, config, onSave, saving }: {
  open: boolean; onOpenChange: (o: boolean) => void; config: Config; onSave: (c: Config) => void; saving: boolean;
}) {
  const [m3u, setM3u] = useState(config.m3uUrl);
  const [epg, setEpg] = useState(config.epgUrl);
  const [host, setHost] = useState("");
  const [user, setUser] = useState("");
  const [pass, setPass] = useState("");
  const [ua, setUa] = useState(config.userAgent);
  const [tmdb, setTmdb] = useState(config.tmdbKey);
  const [osKey, setOsKey] = useState(config.osKey ?? "");
  const [osUser, setOsUser] = useState(config.osUser ?? "");
  const [osPass, setOsPass] = useState(config.osPass ?? "");
  const [subdl, setSubdl] = useState(config.subdlKey ?? "");
  const [pluto, setPluto] = useState(config.pluto ?? true);
  useEffect(() => { setM3u(config.m3uUrl); setEpg(config.epgUrl); setUa(config.userAgent); setTmdb(config.tmdbKey); setOsKey(config.osKey ?? ""); setOsUser(config.osUser ?? ""); setOsPass(config.osPass ?? ""); setSubdl(config.subdlKey ?? ""); setPluto(config.pluto ?? true); }, [config, open]);
  const UAS = ["TiviMate/4.7.0", "VLC/3.0.20 LibVLC/3.0.20", "Mozilla/5.0", "okhttp/4.9.0", "Lavf/61.7.100"];

  const build = () => {
    const h = host.trim().replace(/\/+$/, "");
    if (!h || !user.trim()) return;
    const u = encodeURIComponent(user.trim()), p = encodeURIComponent(pass);
    setM3u(`${h}/get.php?username=${u}&password=${p}&type=m3u_plus&output=ts`);
    setEpg(`${h}/xmltv.php?username=${u}&password=${p}`);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Fuentes</DialogTitle>
          <DialogDescription>
            Pega la URL de tu lista M3U y la de tu guía EPG (XMLTV, .xml o .xml.gz). Son las mismas que usas en otras apps de IPTV.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <label className="block text-sm">
            <span className="text-muted-foreground">Lista M3U</span>
            <Input className="mt-1" value={m3u} onChange={(e) => setM3u(e.target.value)} placeholder="http://servidor/get.php?username=…&password=…&type=m3u_plus&output=ts" />
          </label>
          <label className="block text-sm">
            <span className="text-muted-foreground">Guía EPG (XMLTV)</span>
            <Input className="mt-1" value={epg} onChange={(e) => setEpg(e.target.value)} placeholder="http://servidor/xmltv.php?username=…&password=…" />
          </label>
          <details className="rounded-lg border p-3 text-sm">
            <summary className="cursor-pointer text-muted-foreground">Tengo servidor, usuario y contraseña (Xtream Codes)</summary>
            <div className="mt-3 grid grid-cols-[2fr_1fr_1fr_auto] gap-2">
              <Input value={host} onChange={(e) => setHost(e.target.value)} placeholder="http://servidor:puerto" />
              <Input value={user} onChange={(e) => setUser(e.target.value)} placeholder="usuario" />
              <Input value={pass} onChange={(e) => setPass(e.target.value)} placeholder="contraseña" type="password" />
              <Button type="button" variant="secondary" onClick={build}>Generar</Button>
            </div>
          </details>
          <label className="block text-sm">
            <span className="text-muted-foreground">User-Agent (identificación ante el proveedor; cámbialo si los canales dan 403)</span>
            <div className="mt-1 flex gap-2">
              <Input value={ua} onChange={(e) => setUa(e.target.value)} list="ua-list" placeholder="TiviMate/4.7.0" />
              <datalist id="ua-list">{UAS.map((u) => <option key={u} value={u} />)}</datalist>
            </div>
          </label>
          <label className="block text-sm">
            <span className="text-muted-foreground">Clave de TMDB (opcional: fotos del reparto, títulos por actor y películas similares). Gratis en themoviedb.org → Ajustes → API</span>
            <Input className="mt-1" value={tmdb} onChange={(e) => setTmdb(e.target.value)} placeholder="v3 api key" type="password" />
          </label>
          <label className="flex items-center gap-3 rounded-lg border p-3 text-sm">
            <Switch checked={pluto} onCheckedChange={setPluto} />
            <span>
              <span className="font-medium">Añadir el catálogo de Pluto TV</span>
              <span className="block text-xs text-muted-foreground">Películas y series gratuitas y legales (con anuncios) que se suman a las del proveedor en Películas y Series, con novedades cada semana. Depende del país.</span>
            </span>
          </label>
          <details className="rounded-lg border p-3 text-sm" open={!!(osKey || subdl)}>
            <summary className="cursor-pointer text-muted-foreground">Subtítulos en español para películas y series en inglés (opcional)</summary>
            <p className="mt-2 text-xs text-muted-foreground">
              Cuando el archivo no trae subtítulos en español, la app los busca fuera y los añade como pista "Español (Latino)".
              OpenSubtitles.com distingue el español latino: crea una cuenta gratis, genera una clave de API en tu perfil (apartado API consumers) y pon aquí la clave y tu usuario y contraseña.
              SubDL es un respaldo gratuito (clave en subdl.com → perfil → API).
            </p>
            <div className="mt-3 grid grid-cols-[1fr_1fr_1fr] gap-2">
              <Input value={osKey} onChange={(e) => setOsKey(e.target.value)} placeholder="OpenSubtitles: clave API" type="password" />
              <Input value={osUser} onChange={(e) => setOsUser(e.target.value)} placeholder="OpenSubtitles: usuario" />
              <Input value={osPass} onChange={(e) => setOsPass(e.target.value)} placeholder="OpenSubtitles: contraseña" type="password" />
            </div>
            <Input className="mt-2" value={subdl} onChange={(e) => setSubdl(e.target.value)} placeholder="SubDL: clave API (opcional)" type="password" />
          </details>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancelar</Button>
          <Button disabled={saving || !m3u.trim()} onClick={() => onSave({ ...config, m3uUrl: m3u, epgUrl: epg, userAgent: ua, tmdbKey: tmdb, osKey, osUser, osPass, subdlKey: subdl, pluto })}>
            {saving ? "Cargando…" : "Guardar y cargar"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
