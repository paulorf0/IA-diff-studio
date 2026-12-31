import { useEffect, useState } from "react";

export type Loaded<T> = { value: T } | { error: string };

/** Carrega de novo quando `key` ou `revision` muda; até a resposta chegar, mantém a anterior da mesma `key`. */
export function useLoaded<T>(key: string | null, revision: number, load: () => Promise<T>): Loaded<T> | null {
  const [state, setState] = useState<{ key: string; loaded: Loaded<T> } | null>(null);
  useEffect(() => {
    if (key === null) return;
    let current = true;
    load().then(
      (value) => current && setState({ key, loaded: { value } }),
      (error: Error) => current && setState({ key, loaded: { error: error.message } }),
    );
    return () => void (current = false);
  }, [key, revision]);
  return state?.key === key ? state.loaded : null;
}
