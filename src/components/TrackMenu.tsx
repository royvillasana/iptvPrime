import React, { useEffect, useRef, useState, type RefObject } from "react";
import { AudioLines, Captions, ChevronDown, Loader2, Minus, Plus, RefreshCw } from "lucide-react";
import type { AltSource } from "@/lib/api";

// Pistas de audio y subtítulos del reproductor: dos botones (Audio, Subtítulos) que despliegan sus opciones.
// WebKit no tipa audioTracks en lib.dom: se declara aquí lo mínimo.
interface AudioTrackLike { id: string; label: string; language: string; enabled: boolean }
interface AudioTrackListLike { length: number; [i: number]: AudioTrackLike; addEventListener(t: string, f: () => void): void; removeEventListener(t: string, f: () => void): void }
type VideoWithTracks = HTMLVideoElement & { audioTracks?: AudioTrackListLike };

const LANG_NAMES: Record<string, string> = { es: "Español", spa: "Español", en: "English", eng: "English", fr: "Français", fra: "Français", fre: "Français", de: "Deutsch", deu: "Deutsch", ger: "Deutsch", it: "Italiano", ita: "Italiano", pt: "Português", por: "Português", ca: "Català", cat: "Català", ja: "日本語", jpn: "日本語", und: "" };
const langName = (code: string) => { const c = (code || "").toLowerCase(); return LANG_NAMES[c] ?? LANG_NAMES[c.split("-")[0]] ?? code; };
const label = (t: { label: string; language: string }, i: number, fallback: string) => {
  const l = (t.label || "").trim();
  // pistas internas sin nombre llegan con el código ("es", "en"): mostrar el idioma
  if (l && !/^[a-z]{2,3}(-[a-z]{2,4})?$/i.test(l)) return l;
  return langName(l || t.language) || `${fallback} ${i + 1}`;
};

// tiempos originales de cada cue, para aplicar el desfase sin acumular errores
const original = new WeakMap<TextTrackCue, [number, number]>();
function applyOffset(v: HTMLVideoElement, offset: number) {
  v.querySelectorAll("track").forEach((el) => {
    const cues = el.track?.cues; if (!cues) return;
    for (let i = 0; i < cues.length; i++) {
      const c = cues[i];
      let o = original.get(c);
      if (!o) { o = [c.startTime, c.endTime]; original.set(c, o); }
      c.startTime = Math.max(0, o[0] + offset); c.endTime = Math.max(0, o[1] + offset);
    }
  });
}

export function TrackMenu({ videoRef, expect, alts, currentUrl, onSwitch, autoSub = null, autoAudio = null, baseOffset = 0, subsLoading = false, subsNote = "", onOtherSub, className = "" }: {
  videoRef: RefObject<HTMLVideoElement | null>;
  expect: { audios: number; subs: number };
  /// el mismo título en otros idiomas (otra fuente): se ofrecen como audios más
  alts?: AltSource[]; currentUrl?: string; onSwitch?: (url: string) => void;
  /// idioma de subtítulos a activar solo (p. ej. "es" con audio en inglés); una vez por fuente
  autoSub?: string | null;
  /// idioma de audio a activar solo al cargar (AVFoundation ignora DEFAULT y elige por el idioma del sistema)
  autoAudio?: string | null;
  /// desfase fijo de los subtítulos externos (p. ej. −inicio cuando ffmpeg arrancó a mitad)
  baseOffset?: number;
  subsLoading?: boolean; subsNote?: string;
  /// pedir otro subtítulo externo (otro cronometraje)
  onOtherSub?: () => void;
  className?: string;
}) {
  const [audios, setAudios] = useState<{ id: string; name: string; on: boolean }[]>([]);
  const [subs, setSubs] = useState<{ id: string; name: string; on: boolean; external: boolean }[]>([]);
  const [open, setOpen] = useState<"audio" | "subs" | null>(null);
  const [anchor, setAnchor] = useState<{ left: number; top: number; up: boolean } | null>(null);
  // el panel se posiciona respecto a la ventana: los contenedores con scroll recortarían un panel absoluto
  const toggle = (which: "audio" | "subs", e: React.MouseEvent<HTMLButtonElement>) => {
    if (open === which) { setOpen(null); return; }
    const r = e.currentTarget.getBoundingClientRect();
    const up = window.innerHeight - r.bottom < 320;
    setAnchor({ left: Math.min(r.left, window.innerWidth - 300), top: up ? window.innerHeight - r.top + 4 : r.bottom + 4, up });
    setOpen(which);
  };
  const panelStyle = anchor ? (anchor.up ? { position: "fixed" as const, left: anchor.left, bottom: anchor.top } : { position: "fixed" as const, left: anchor.left, top: anchor.top }) : {};
  const [userOffset, setUserOffset] = useState(0);
  const autoDone = useRef<string>("");
  const autoPick = useRef<{ track: TextTrack; at: number } | null>(null);
  const autoAudioDone = useRef<string>("");
  const wrap = useRef<HTMLDivElement>(null);

  // leer pistas del vídeo y reaccionar a cambios
  useEffect(() => {
    const v = videoRef.current as VideoWithTracks | null;
    if (!v) return;
    const externalTracks = () => new Set(Array.from(v.querySelectorAll("track")).map((el) => el.track));
    const read = () => {
      const a = v.audioTracks;
      // forzar el audio del idioma pedido la primera vez que aparecen las pistas de esta fuente
      if (a && autoAudio && a.length > 1 && autoAudioDone.current !== (currentUrl ?? "")) {
        const codes: Record<string, string[]> = { es: ["es", "spa", "esp"], en: ["en", "eng"], fr: ["fr", "fra", "fre"], it: ["it", "ita"], de: ["de", "deu", "ger"], pt: ["pt", "por"] };
        const want = codes[autoAudio] ?? [autoAudio];
        const names: Record<string, RegExp> = { es: /español|spanish|castellano|latino/i, en: /english|inglés/i };
        let idx = -1;
        for (let i = 0; i < a.length; i++) { const l = (a[i].language || "").toLowerCase(); if (want.some((w) => l === w || l.startsWith(w + "-"))) { idx = i; break; } }
        if (idx < 0 && names[autoAudio]) for (let i = 0; i < a.length; i++) if (names[autoAudio].test(a[i].label || "")) { idx = i; break; }
        if (idx >= 0) { autoAudioDone.current = currentUrl ?? ""; for (let i = 0; i < a.length; i++) a[i].enabled = i === idx; }
      }
      setAudios(a ? Array.from({ length: a.length }, (_, i) => ({ id: a[i].id || String(i), name: label(a[i], i, "Audio"), on: a[i].enabled })) : []);
      const ext = externalTracks();
      const list = Array.from(v.textTracks).filter((x) => x.kind === "subtitles");
      // activar solos los subtítulos pedidos la primera vez que aparecen para esta fuente:
      // latino externo > español interno (sincronía exacta) > español externo
      if (autoSub && list.length > 0 && autoDone.current !== (currentUrl ?? "") && !list.some((x) => x.mode === "showing")) {
        const match = (x: TextTrack) => (x.language || "").toLowerCase().startsWith(autoSub) || /español|spanish/i.test(x.label || "");
        const pick = list.find((x) => ext.has(x) && match(x) && /latino/i.test(x.label || ""))
          ?? list.find((x) => !ext.has(x) && match(x))
          ?? list.find(match);
        if (pick) { autoDone.current = currentUrl ?? ""; autoPick.current = { track: pick, at: Date.now() }; list.forEach((x) => { x.mode = x === pick ? "showing" : "disabled"; }); }
      }
      // WebKit rehace la selección de pistas al cargar metadatos y puede desactivar la elegida: reponerla unos segundos
      const ap = autoPick.current;
      if (ap && Date.now() - ap.at < 15_000 && ap.track.mode !== "showing" && !list.some((x) => x.mode === "showing") && list.includes(ap.track)) ap.track.mode = "showing";
      setSubs(list.map((x, i) => ({ id: x.id || String(i), name: label(x, i, "Subtítulos"), on: x.mode === "showing", external: ext.has(x) })));
    };
    read();
    const a = v.audioTracks, t = v.textTracks;
    const evs = ["addtrack", "removetrack", "change"];
    evs.forEach((e) => { a?.addEventListener(e, read); t.addEventListener(e, read); });
    v.addEventListener("loadedmetadata", read); v.addEventListener("emptied", read);
    return () => {
      evs.forEach((e) => { a?.removeEventListener(e, read); t.removeEventListener(e, read); });
      v.removeEventListener("loadedmetadata", read); v.removeEventListener("emptied", read);
    };
  }, [videoRef, autoSub, autoAudio, currentUrl]);

  // desfase: al cambiar de fuente se reinicia; se aplica a los cues cuando cargan y cuando cambia el valor
  useEffect(() => { setUserOffset(0); }, [currentUrl]);
  useEffect(() => {
    const v = videoRef.current; if (!v) return;
    const total = baseOffset + userOffset;
    const apply = () => applyOffset(v, total);
    apply();
    const els = Array.from(v.querySelectorAll("track"));
    els.forEach((el) => { el.addEventListener("load", apply); el.track?.addEventListener("cuechange", apply); });
    const id = setInterval(apply, 2000); // por si los cues llegan después del evento load
    return () => { els.forEach((el) => { el.removeEventListener("load", apply); el.track?.removeEventListener("cuechange", apply); }); clearInterval(id); };
  }, [videoRef, baseOffset, userOffset, subs.length]);

  // cerrar el panel al pulsar fuera
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => { if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(null); };
    document.addEventListener("mousedown", h); return () => document.removeEventListener("mousedown", h);
  }, [open]);

  const pickAudio = (id: string) => {
    const a = (videoRef.current as VideoWithTracks | null)?.audioTracks; if (!a) return;
    for (let i = 0; i < a.length; i++) a[i].enabled = (a[i].id || String(i)) === id;
    setAudios((x) => x.map((t) => ({ ...t, on: t.id === id })));
  };
  const pickSub = (id: string) => {
    const t = videoRef.current?.textTracks; if (!t) return;
    Array.from(t).forEach((x, i) => { if (x.kind === "subtitles") x.mode = (x.id || String(i)) === id ? "showing" : "disabled"; });
    setSubs((x) => x.map((s) => ({ ...s, on: s.id === id })));
  };

  const realAudio = expect.audios > 1 && audios.length > 1;
  const altList = (alts ?? []).length > 1 ? alts! : [];
  const hasAudio = realAudio || altList.length > 0;
  const hasSubs = subs.length > 0 || subsLoading || !!subsNote || !!onOtherSub;
  if (!hasAudio && !hasSubs) return null;

  const currentAudio = realAudio ? audios.find((a) => a.on)?.name : altList.find((a) => a.url === currentUrl)?.label;
  const currentSub = subs.find((s) => s.on);
  const activeExternal = !!currentSub?.external;
  const btn = (on: boolean) => `flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors ${on ? "border-primary bg-primary/10 text-foreground" : "border-border bg-background text-muted-foreground hover:text-foreground"}`;
  const opt = (on: boolean) => `block w-full rounded px-2 py-1 text-left text-xs transition-colors ${on ? "bg-primary text-primary-foreground" : "hover:bg-accent"}`;
  const fmt = (n: number) => `${n > 0 ? "+" : ""}${n.toFixed(1)} s`;

  return (
    <div ref={wrap} className={`relative flex flex-wrap items-center gap-2 text-xs ${className}`}>
      {hasAudio && (
        <div className="relative">
          <button type="button" className={btn(open === "audio")} onClick={(e) => toggle("audio", e)}>
            <AudioLines className="size-3.5" /> Audio{currentAudio ? <span className="text-muted-foreground">· {currentAudio}</span> : null} <ChevronDown className="size-3" />
          </button>
          {open === "audio" && (
            <div style={panelStyle} className="z-50 min-w-[200px] rounded-md border bg-popover p-1 shadow-lg">
              {realAudio && audios.map((a) => <button key={a.id} type="button" className={opt(a.on)} onClick={() => { pickAudio(a.id); setOpen(null); }}>{a.name}</button>)}
              {realAudio && altList.length > 0 && <div className="my-1 border-t" />}
              {altList.map((a) => {
                const on = a.url === currentUrl;
                if (on && realAudio) return null; // la fuente actual ya está representada por sus pistas reales
                return <button key={a.url} type="button" className={opt(on)} onClick={() => { if (!on) onSwitch?.(a.url); setOpen(null); }}>{a.label}{!on && <span className="ml-1 text-[10px] opacity-60">(otra versión)</span>}</button>;
              })}
            </div>
          )}
        </div>
      )}
      {hasSubs && (
        <div className="relative">
          <button type="button" className={btn(open === "subs")} onClick={(e) => toggle("subs", e)}>
            <Captions className="size-3.5" /> Subtítulos<span className="text-muted-foreground">· {currentSub ? currentSub.name : "no"}</span>
            {subsLoading && <Loader2 className="size-3 animate-spin" />} <ChevronDown className="size-3" />
          </button>
          {open === "subs" && (
            <div style={panelStyle} className="z-50 min-w-[260px] rounded-md border bg-popover p-1 shadow-lg">
              <button type="button" className={opt(!currentSub)} onClick={() => { pickSub(""); setOpen(null); }}>Sin subtítulos</button>
              {subs.map((s) => <button key={s.id} type="button" className={opt(s.on)} onClick={() => { pickSub(s.id); setOpen(null); }}>{s.name}</button>)}
              {subsLoading && <div className="flex items-center gap-1 px-2 py-1 text-muted-foreground"><Loader2 className="size-3 animate-spin" /> Buscando subtítulos…</div>}
              {subsNote && !subsLoading && <div className="px-2 py-1 text-muted-foreground">{subsNote}</div>}
              {(activeExternal || onOtherSub) && <div className="my-1 border-t" />}
              {activeExternal && (
                <div className="px-2 py-1">
                  <div className="mb-1 text-[10px] uppercase tracking-wide text-muted-foreground">Desfase (si van adelantados o atrasados)</div>
                  <div className="flex items-center gap-1">
                    <button type="button" className="rounded border px-1.5 py-0.5 hover:bg-accent" onClick={() => setUserOffset((o) => +(o - 1).toFixed(1))} title="−1 s"><Minus className="size-3" />1</button>
                    <button type="button" className="rounded border px-1.5 py-0.5 hover:bg-accent" onClick={() => setUserOffset((o) => +(o - 0.1).toFixed(1))} title="−0,1 s"><Minus className="size-3" />0,1</button>
                    <span className="min-w-[52px] text-center font-mono">{fmt(userOffset)}</span>
                    <button type="button" className="rounded border px-1.5 py-0.5 hover:bg-accent" onClick={() => setUserOffset((o) => +(o + 0.1).toFixed(1))} title="+0,1 s"><Plus className="size-3" />0,1</button>
                    <button type="button" className="rounded border px-1.5 py-0.5 hover:bg-accent" onClick={() => setUserOffset((o) => +(o + 1).toFixed(1))} title="+1 s"><Plus className="size-3" />1</button>
                    {userOffset !== 0 && <button type="button" className="ml-1 text-muted-foreground hover:text-foreground" onClick={() => setUserOffset(0)}>reiniciar</button>}
                  </div>
                  <div className="mt-1 text-[10px] text-muted-foreground">Si aparecen antes que la voz, suma; si aparecen después, resta.</div>
                </div>
              )}
              {onOtherSub && (
                <button type="button" className="mt-1 flex w-full items-center gap-1 rounded px-2 py-1 text-left hover:bg-accent" onClick={() => onOtherSub()} disabled={subsLoading}>
                  <RefreshCw className="size-3" /> Otro subtítulo (otro cronometraje)
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
