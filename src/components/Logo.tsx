import { useState } from "react";
import { Tv } from "lucide-react";
import { img } from "@/lib/api";

export function Logo({ src, size = 56 }: { src: string; size?: number }) {
  const [broken, setBroken] = useState(false);
  const cls = "shrink-0 rounded-lg bg-black/60 object-contain";
  if (!src || broken)
    return (
      <div className={`${cls} flex items-center justify-center text-muted-foreground`} style={{ width: size, height: size }}>
        <Tv className="size-5" />
      </div>
    );
  return <img src={img(src)} alt="" loading="lazy" className={cls} style={{ width: size, height: size }} onError={() => setBroken(true)} />;
}
