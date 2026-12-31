import type { ReactNode } from "react";
import { Icon, type IconName } from "../Icon.tsx";

export function EmptyState({ icon, title, text, children }: { icon: IconName; title: string; text: string; children?: ReactNode }) {
  return (
    <div className="empty-state">
      <Icon name={icon} size={24} />
      <h2>{title}</h2>
      <p>{text}</p>
      {children}
    </div>
  );
}
