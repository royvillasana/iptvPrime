import { useEffect, useState, type RefObject } from "react";
import { AudioLines, Captions } from "lucide-react";

// Pistas de audio y subtítulos que expone el reproductor nativo (renditions HLS).
// WebKit no tipa audioTracks en lib.dom: se declara aquí lo mínimo.
interface AudioTrackLike { id: string; label: string; language: string; enabled: boolean }
interface AudioTrackListLike { length: number; [i: number]: AudioTrackLike; addEventListener(t: string, f: () => void): void; removeEventListener(t: string, f: () => void): void }
type VideoWithTracks = HTMLVideoElement & { audioTracks?: AudioTrackListLike };

const label = (t: { label: string; language: string }, i: number, fallback: string) =>
  t.label || t.language || `${fallback} ${i + 1}`;

// `expect`: pistas que el backend puso en la lista HLS; así no se ofrece la pista CEA-608 incrustada
// que WebKit añade a todo HLS (kind "captions") ni un audio único.
export function TrackMenu({ videoRef, expect, className = "" }: { videoRef: RefObject<HTMLVideoElement | null>; expect: { audios: number; subs: number }; className?: string }) {
  const [audios, setAudios] = useState<{ id: string; name: string; on: boolean }[]>([]);
  const [subs, setSubs] = useState<{ id: string; name: string; on: boolean }[]>([]);

  useEffect(() => {
    const v = videoRef.current as VideoWithTracks | null;
    if (!v) return;
    const read = () => {
      const a = v.audioTracks;
      setAudios(a ? Array.from({ length: a.length }, (_, i) => ({ id: a[i].id || String(i), name: label(a[i], i, "Audio"), on: a[i].enabled })) : []);
      const t = v.textTracks;
      setSubs(Array.from(t).filter((x) => x.kind === "subtitles")
        .map((x, i) => ({ id: x.id || String(i), name: label(x, i, "Subtítulos"), on: x.mode === "showing" })));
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
  }, [videoRef]);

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

  const showAudio = expect.audios > 1 && audios.length > 1;
  const showSubs = expect.subs > 0 && subs.length > 0;
  if (!showAudio && !showSubs) return null;
  const chip = (on: boolean) => `rounded-full border px-2.5 py-0.5 text-xs transition-colors ${on ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background text-muted-foreground hover:text-foreground"}`;
  return (
    <div className={`flex flex-col gap-1.5 text-xs ${className}`}>
      {showAudio && (
        <div className="flex flex-wrap items-center gap-1.5">
          <AudioLines className="size-3.5 text-muted-foreground" aria-label="Audio" />
          {audios.map((a) => <button key={a.id} type="button" className={chip(a.on)} onClick={() => pickAudio(a.id)}>{a.name}</button>)}
        </div>
      )}
      {showSubs && (
        <div className="flex flex-wrap items-center gap-1.5">
          <Captions className="size-3.5 text-muted-foreground" aria-label="Subtítulos" />
          <button type="button" className={chip(!subs.some((x) => x.on))} onClick={() => pickSub("")}>Sin subtítulos</button>
          {subs.map((x) => <button key={x.id} type="button" className={chip(x.on)} onClick={() => pickSub(x.id)}>{x.name}</button>)}
        </div>
      )}
    </div>
  );
}
