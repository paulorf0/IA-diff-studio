import { Icon } from "../Icon.tsx";

type Props = { canExpand: boolean; canCollapse: boolean; onExpand: () => void; onCollapse: () => void };

export function FolderButtons({ canExpand, canCollapse, onExpand, onCollapse }: Props) {
  return (
    <div className="folder-buttons">
      <button className="icon-button" aria-label="Expandir todas as pastas" title="Expandir todas as pastas" disabled={!canExpand} onClick={onExpand}><Icon name="unfold" /></button>
      <button className="icon-button" aria-label="Recolher todas as pastas" title="Recolher todas as pastas" disabled={!canCollapse} onClick={onCollapse}><Icon name="fold" /></button>
    </div>
  );
}
