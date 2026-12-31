import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

const STEP = 16;
const keySteps: Record<string, number> = { ArrowLeft: -STEP, ArrowRight: STEP, ArrowUp: -STEP, ArrowDown: STEP };

type Props = {
  name: "files" | "before" | "chat" | "comments" | "filters" | "detail";
  label: string;
  /** Borda do painel onde fica a alça. */
  edge: "left" | "right" | "top";
  /** Guarda a largura como parte da do elemento em volta, para manter a proporção quando ele muda. */
  relative?: boolean;
};

/** Redimensiona o elemento que a contém, pela variável `--<name>-size`; os limites ficam no CSS dele. */
export function Resizer({ name, label, edge, relative = false }: Props) {
  const key = `studio-tamanho-${name}`;
  const property = `--${name}-size`;
  const handle = useRef<HTMLDivElement>(null);
  const drag = useRef<{ from: number; size: number } | null>(null);
  const [size, setSize] = useState(() => Number(localStorage.getItem(key)) || null);

  const apply = (value: number) => document.documentElement.style.setProperty(property, `${value}${relative ? "%" : "px"}`);
  const measure = () => {
    const panel = handle.current!.parentElement!;
    return edge === "top" ? panel.offsetHeight : panel.offsetWidth;
  };
  const toUnit = (pixels: number) => (relative ? (pixels / handle.current!.parentElement!.parentElement!.offsetWidth) * 100 : pixels);
  const position = (event: PointerEvent) => (edge === "top" ? event.clientY : event.clientX);
  const resize = (from: number, delta: number) => {
    apply(toUnit(Math.max(1, edge === "right" ? from + delta : from - delta)));
    // Guarda o tamanho que o CSS aceitou, não o pedido.
    const actual = toUnit(measure());
    apply(actual);
    setSize(actual);
    localStorage.setItem(key, String(actual));
  };
  const reset = () => {
    document.documentElement.style.removeProperty(property);
    localStorage.removeItem(key);
    setSize(null);
  };

  useLayoutEffect(() => {
    if (size !== null) apply(size);
  }, []);

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { from: position(event), size: measure() };
  };
  const onPointerMove = (event: PointerEvent) => {
    if (drag.current) resize(drag.current.size, position(event) - drag.current.from);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const step = keySteps[event.key];
    if (step === undefined || (edge === "top") !== (event.key === "ArrowUp" || event.key === "ArrowDown")) return;
    event.preventDefault();
    resize(measure(), step);
  };

  return (
    <div
      ref={handle} className="resizer" data-edge={edge} role="separator" tabIndex={0}
      aria-label={label} aria-orientation={edge === "top" ? "horizontal" : "vertical"} aria-valuenow={size === null ? undefined : Math.round(size)}
      title="Arraste para redimensionar; clique duas vezes para voltar ao padrão"
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onLostPointerCapture={() => (drag.current = null)}
      onDoubleClick={reset} onKeyDown={onKeyDown}
    />
  );
}
