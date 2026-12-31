import { useState } from "react";

const NONE: ReadonlySet<string> = new Set();

/**
 * Seleção de arquivos como a do VS Code. `paths` são todos os arquivos, e `shown`, os que estão à mostra, na ordem da tela.
 * Volta a ficar vazia quando `scope` muda.
 */
export function usePicks(paths: string[], shown: string[], scope: string) {
  const [state, setState] = useState({ scope, picked: NONE, anchor: null as string | null });
  // Quem sai da lista sai também da seleção, para não voltar selecionado se mudar de novo.
  const picked = state.scope === scope ? new Set(paths.filter((path) => state.picked.has(path))) : NONE;
  if (state.scope !== scope || picked.size !== state.picked.size) setState({ ...state, scope, picked });

  const pick = (next: Iterable<string>, anchor: string | null) => setState({ scope, picked: new Set(next), anchor });
  return {
    paths: paths.filter((path) => picked.has(path)),
    has: (path: string) => picked.has(path),
    only: (path: string) => pick([path], path),
    all: () => pick(paths, state.anchor),
    clear: () => pick([], null),
    /** Tira se todos já estiverem selecionados; senão, inclui os que faltam. */
    toggle: (some: string[]) => {
      const isPicked = some.every((path) => picked.has(path));
      pick(isPicked ? [...picked].filter((path) => !some.includes(path)) : [...picked, ...some], some[0] ?? null);
    },
    /** Seleciona de `from` ou, sem ele, do último arquivo clicado até este. */
    extendTo: (path: string, from?: string) => {
      const anchor = [from, state.anchor].find((item) => typeof item === "string" && shown.includes(item)) ?? path;
      const [start, end] = [shown.indexOf(anchor), shown.indexOf(path)].sort((a, b) => a - b);
      pick(shown.slice(start, end! + 1), anchor);
    },
  };
}
