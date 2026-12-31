import { useEffect, useRef } from "react";
import { Icon, type IconName } from "../Icon.tsx";

export type MenuItem = { icon: IconName; label: string; onSelect: () => void; /** Por que não dá para escolher. */ blocked?: string | undefined } | "separator";

type Props = { label: string; x: number; y: number; items: MenuItem[]; onClose: () => void };

export function Menu({ label, x, y, items, onClose }: Props) {
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = menu.current!;
    element.showPopover();
    element.style.left = `${Math.max(8, Math.min(x, innerWidth - element.offsetWidth - 8))}px`;
    element.style.top = `${Math.max(8, Math.min(y, innerHeight - element.offsetHeight - 8))}px`;
    element.querySelector("button")?.focus();
  }, [x, y]);

  return (
    <div
      ref={menu} popover="auto" role="menu" aria-label={label} className="menu"
      onToggle={(event) => event.newState === "closed" && onClose()}
    >
      {items.map((item, index) => item === "separator" ? <hr key={index} /> : (
        <button key={index} role="menuitem" disabled={item.blocked !== undefined} title={item.blocked} onClick={() => {
          menu.current!.hidePopover();
          item.onSelect();
        }}
        >
          <Icon name={item.icon} />{item.label}
        </button>
      ))}
    </div>
  );
}
