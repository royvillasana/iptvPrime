import { useCallback, useEffect, useRef, useState } from "react";
import Hls from "hls.js";
import { Button } from "@/components/ui/button";
import { Logo } from "./Logo";
import { api, type ChannelDetail } from "@/lib/api";
import { ArrowLeftRight, Loader2, Volume2, VolumeX, X } from "lucide-react";

/// Segundo canal de la multivista: usa la ranura 1 del backend (su propio ffmpeg y carpeta HLS).
/// Solo uno de los dos paneles tiene audio; este va silenciado salvo que `audio` sea true.
export function SecondPlayer({ channelKey, audio, ffmpeg, onAudio, onSwap, onClose, theater }: {
  channelKey: number; audio: boolean; ffmpeg: string | null;
  onAudio: () => void; onSwap: () => void; onClose: () => void; theater: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const triedFfmpeg = useRef(false);
  const [detail, setDetail] = useState<ChannelDetail | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const teardown = useCallback(() => {
    hlsRef.current?.destroy(); hlsRef.current = null;
    const v = videoRef.current;
    if (v) { v.pause(); v.removeAttribute("src"); v.load(); }
  }, []);

  const play = useCallback(async (url: string, forceFfmpeg: boolean) => {
    const v = videoRef.current; if (!v) return;
    teardown(); setBusy(true); setMsg(forceFfmpeg ? "Convirtiendo…" : "Conectando…");
    try {
      const info = await api.startStream(url, forceFfmpeg, 0, null, 1);
      if (info.mode === "ffmpeg") triedFfmpeg.current = true;
      if (v.canPlayType("application/vnd.apple.mpegurl")) {
        v.src = info.url;
      } else if (Hls.isSupported()) {
        const h = new Hls({ liveSyncDurationCount: 3 });
        hlsRef.current = h; h.loadSource(info.url); h.attachMedia(v);
        h.on(Hls.Events.ERROR, (_, data) => { if (data.fatal) onError(url); });
      }
      await v.play().catch(() => {});
      setMsg("");
    } catch (e) {
      setMsg(String(e));
    } finally {
      setBusy(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [teardown]);

  function onError(url: string) {
    if (!triedFfmpeg.current && ffmpeg) { play(url, true); return; }
    setMsg("No se pudo reproducir este canal");
  }

  useEffect(() => {
    let alive = true;
    triedFfmpeg.current = false;
    setDetail(null);
    api.channel(channelKey).then((c) => { if (!alive) return; setDetail(c); play(c.url, false); });
    return () => { alive = false; teardown(); api.stopStream(1).catch(() => {}); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channelKey]);

  // el audio activo se decide fuera: aquí solo se aplica
  useEffect(() => { const v = videoRef.current; if (v) v.muted = !audio; }, [audio]);

  return (
    <div className={`group relative h-full min-h-0 ${theater ? "w-full" : ""}`}>
      <video ref={videoRef} controls controlsList="nofullscreen" playsInline muted={!audio} onError={() => detail && onError(detail.url)}
        className={theater ? "h-full w-full bg-black" : "h-full max-h-full w-full rounded-lg bg-black object-contain"} />
      <div className={`pointer-events-none absolute bottom-14 left-2 flex max-w-[80%] items-center gap-2 rounded-md bg-black/60 px-2 py-1 text-xs transition-opacity ${audio ? "ring-1 ring-emerald-500" : "opacity-80"}`}>
        {detail && <Logo src={detail.logo} size={20} />}
        <span className="truncate">{detail?.name ?? "Cargando…"}</span>
        {audio ? <Volume2 className="size-3.5 shrink-0 text-emerald-400" /> : <VolumeX className="size-3.5 shrink-0 text-muted-foreground" />}
      </div>
      <div className="absolute left-1/2 top-2 flex -translate-x-1/2 gap-1 opacity-70 transition-opacity hover:opacity-100">
        <Button size="icon" variant="secondary" onClick={onAudio} title={audio ? "Audio activo en este canal" : "Oír este canal"}>{audio ? <Volume2 /> : <VolumeX />}</Button>
        <Button size="icon" variant="secondary" onClick={onSwap} title="Intercambiar con el principal"><ArrowLeftRight /></Button>
        <Button size="icon" variant="secondary" onClick={onClose} title="Cerrar este canal"><X /></Button>
      </div>
      {(busy || msg) && (
        <div className="pointer-events-none absolute inset-x-0 top-12 flex justify-center">
          <span className="flex items-center gap-1 rounded-md bg-black/60 px-2 py-1 text-xs">{busy && <Loader2 className="size-3.5 animate-spin" />}{msg}</span>
        </div>
      )}
    </div>
  );
}
