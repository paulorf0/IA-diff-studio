import type { ReactNode } from "react";

const shapes = {
  folder: <path d="M2 4.5h4L7.5 6H14v7H2z" />,
  branch: <><circle cx="4.5" cy="3.5" r="1.5" /><circle cx="4.5" cy="12.5" r="1.5" /><circle cx="11.5" cy="5" r="1.5" /><path d="M4.5 5v6M11.5 6.5c0 3-4 2.5-7 4" /></>,
  comment: <path d="M2.5 3.5h11V11H7l-3 2.5V11H2.5z" />,
  terminal: <path d="M2 3h12v10H2zM5 6l2 2-2 2M8.5 10H11" />,
  pencil: <path d="M3 13l.7-2.8 6.8-6.8 2.1 2.1-6.8 6.8z" />,
  trash: <path d="M3.5 4.5h9M6.5 4.5V3h3v1.5M5 4.5l.5 8.5h5l.5-8.5" />,
  undo: <path d="M6 3L3 6l3 3M3 6h6.5a3.5 3.5 0 0 1 0 7H6" />,
  redo: <path d="M10 3l3 3-3 3M13 6H6.5a3.5 3.5 0 0 0 0 7H10" />,
  check: <path d="M3.5 8.5l3 3 6-7" />,
  clock: <><circle cx="8" cy="8" r="5.5" /><path d="M8 5v3.2l2 1.3" /></>,
  close: <path d="M4 4l8 8M12 4l-8 8" />,
  up: <path d="M4 10l4-4 4 4" />,
  down: <path d="M4 6l4 4 4-4" />,
  left: <path d="M10 4l-4 4 4 4" />,
  right: <path d="M6 4l4 4-4 4" />,
  plus: <path d="M8 3v10M3 8h10" />,
  dots: <path d="M3.5 8h.01M8 8h.01M12.5 8h.01" strokeWidth="2.4" />,
  dot: <circle cx="8" cy="8" r="3" fill="currentColor" />,
  tag: <path d="M2.5 2.5h5l6 6-5 5-6-6zM5.3 5.3h.01" />,
  copy: <path d="M6 6h7v7H6zM10 6V3H3v7h3" />,
  archive: <path d="M2 3h12v3H2zM3 6v7h10V6M6.5 9h3" />,
  pause: <path d="M6 4v8M10 4v8" />,
  expand: <path d="M9 3h4v4M13 3L9 7M7 13H3V9M3 13l4-4" />,
  shrink: <path d="M13 7H9V3M9 7l4-4M3 9h4v4M7 9l-4 4" />,
  unfold: <path d="M5 6l3-3 3 3M5 10l3 3 3-3" />,
  fold: <path d="M5 3l3 3 3-3M5 13l3-3 3 3" />,
  refresh: <path d="M13 8a5 5 0 1 1-1.5-3.5L13 6M13 3v3h-3" />,
  pull: <path d="M8 2.5v8M4.5 7L8 10.5 11.5 7M3 13.5h10" />,
  push: <path d="M8 13.5v-8M4.5 9L8 5.5 11.5 9M3 2.5h10" />,
  link: <path d="M7 9a2.5 2.5 0 0 0 3.5 0l2-2A2.5 2.5 0 0 0 9 3.5l-1 1M9 7a2.5 2.5 0 0 0-3.5 0l-2 2A2.5 2.5 0 0 0 7 12.5l1-1" />,
  sidebar: <path d="M2 3h12v10H2zM6 3v10" />,
  file: <path d="M4 2h5l3 3v9H4zM9 2v3h3" />,
  warning: <path d="M8 2.5L14 13H2zM8 6.5v3M8 11v.4" />,
  shield: <><path d="M8 2l5 2v4c0 3-2 5-5 6-3-1-5-3-5-6V4z" /><path d="M8 5.5v3M8 10.3v.4" /></>,
  offline: <path d="M2 2l12 12M4 8.5a6 6 0 0 1 2-1.4M12 8.5A6 6 0 0 0 9 6.7M2 6a9 9 0 0 1 2.4-1.7M14 6a9 9 0 0 0-7-2.4M8 12v.3" />,
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof shapes;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg
      className="icon" aria-hidden="true" width={size} height={size} viewBox="0 0 16 16"
      fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"
    >
      {shapes[name]}
    </svg>
  );
}
