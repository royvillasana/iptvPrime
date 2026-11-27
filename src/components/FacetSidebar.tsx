import { useEffect, useState, type ReactNode } from "react";
import { api, img, type Facets, type Filter, type GroupCount } from "@/lib/api";
import { useFavs } from "@/lib/favs";
import { countryIcon, sportIcon } from "@/lib/icons";
import { Button } from "@/components/ui/button";
import { ManageListsDialog } from "./Favorites";
import { ChevronDown, ChevronRight, Settings2, Star, X } from "lucide-react";

function LogoIcon({ src }: { src?: string }) {
  const [ok, setOk] = useState(true);
  if (!src || !ok) return <span className="inline-block size-5 shrink-0 rounded bg-muted" />;
  return <img src={img(src)} alt="" loading="lazy" className="size-5 shrink-0 rounded bg-black/50 object-contain" onError={() => setOk(false)} />;
}

function Section({ title, items, value, onPick, open, onToggle, icon, max = 12, extra }: {
  title: string; items: GroupCount[]; value: string; onPick: (v: string) => void; open: boolean; onToggle: () => void;
  icon: (g: GroupCount) => ReactNode; max?: number; extra?: ReactNode;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, max);
  return (
    <div className="border-b">
      <div className="flex items-center">
        <button onClick={onToggle} className="flex flex-1 items-center justify-between px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground hover:text-foreground">
          <span>{title}{value && <span className="ml-1 normal-case tracking-normal text-primary">· {value}</span>}</span>
          {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
        </button>
        {extra}
      </div>
      {open && (
        <div className="pb-2">
          {value && <div onClick={() => onPick("")} className="cursor-pointer px-3 py-1 text-xs text-muted-foreground hover:text-foreground">✕ Quitar filtro</div>}
          {shown.map((it) => (
            <div key={it.name} onClick={() => onPick(it.name === value ? "" : it.name)}
              className={`flex cursor-pointer items-center gap-2 px-3 py-1 text-sm hover:bg-accent ${it.name === value ? "bg-accent font-medium" : ""}`}>
              <span className="flex w-5 shrink-0 items-center justify-center text-muted-foreground">{icon(it)}</span>
              <span className="flex-1 truncate">{it.name}</span><span className="shrink-0 text-xs text-muted-foreground">{it.count}</span>
            </div>
          ))}
          {items.length > max && (
            <button onClick={() => setAll(!all)} className="px-3 py-1 text-xs text-primary hover:underline">{all ? "Mostrar menos" : `Mostrar ${items.length - max} más`}</button>
          )}
        </div>
      )}
    </div>
  );
}

export function FacetSidebar({ filter, onChange, refreshKey }: { filter: Filter; onChange: (f: Filter) => void; refreshKey: number }) {
  const lists = useFavs();
  const [facets, setFacets] = useState<Facets | null>(null);
  const [manage, setManage] = useState(false);
  const [open, setOpen] = useState({ lists: true, sports: true, networks: true, countries: true, groups: false });
  useEffect(() => { api.facets(filter).then(setFacets); }, [filter, refreshKey, lists]);
  const active = Object.values(filter).some(Boolean);
  const set = (k: keyof Filter) => (v: string) => onChange({ ...filter, [k]: v });
  const toggle = (k: keyof typeof open) => () => setOpen((o) => ({ ...o, [k]: !o[k] }));
  if (!facets) return <aside className="w-[240px] shrink-0 border-r" />;
  const listItems: GroupCount[] = facets.lists.map((l) => ({ name: l.name, count: l.count }));
  const listName = facets.lists.find((l) => l.id === filter.list)?.name ?? "";
  return (
    <aside className="flex w-[240px] shrink-0 flex-col overflow-y-auto border-r">
      <div className="flex items-center justify-between px-3 py-2">
        <span className="text-sm font-semibold">Tipos</span>
        {active && <Button size="sm" variant="ghost" onClick={() => onChange({ group: "", country: "", sport: "", network: "", list: "" })}><X /> Limpiar</Button>}
      </div>
      <Section title="Mis listas" items={listItems} value={listName} open={open.lists} onToggle={toggle("lists")}
        onPick={(name) => onChange({ ...filter, list: facets.lists.find((l) => l.name === name)?.id ?? "" })}
        icon={() => <Star className="size-4 text-yellow-400" />}
        extra={<Button size="icon" variant="ghost" title="Gestionar listas" onClick={() => setManage(true)}><Settings2 /></Button>} />
      <Section title="Deportes" items={facets.sports} value={filter.sport} onPick={set("sport")} open={open.sports} onToggle={toggle("sports")} icon={(g) => sportIcon(g.name)} />
      <Section title="Cadenas deportivas" items={facets.networks} value={filter.network} onPick={set("network")} open={open.networks} onToggle={toggle("networks")} icon={(g) => <LogoIcon src={g.icon} />} />
      <Section title="Países" items={facets.countries} value={filter.country} onPick={set("country")} open={open.countries} onToggle={toggle("countries")} icon={(g) => countryIcon(g.name)} />
      <Section title="Grupos del proveedor" items={facets.groups} value={filter.group} onPick={set("group")} open={open.groups} onToggle={toggle("groups")} icon={(g) => <LogoIcon src={g.icon} />} max={20} />
      <ManageListsDialog open={manage} onClose={() => setManage(false)} />
    </aside>
  );
}
