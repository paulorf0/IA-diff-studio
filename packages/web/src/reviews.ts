import { useEffect, useState } from "react";
import type { Diff } from "@studio/plugin-api";
import type { Connection } from "./connection.ts";

/** `changed`: foi revisado, mas mudou depois. */
export type ReviewStatus = "reviewed" | "changed" | null;
export type Reviews = ReturnType<typeof useReviews>;

type Signatures = Record<string, string>;

function readMarks(key: string): Signatures {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "{}") as Signatures;
  } catch {
    return {};
  }
}

/** Arquivos já revisados. Cada marca guarda a assinatura do diff, e deixa de valer quando ela muda. */
export function useReviews(root: string, { target, files }: Diff, revision: number, connection: Connection, offline: boolean) {
  const storageKey = `studio-revisados:${root}`;
  const [marks, setMarks] = useState(() => readMarks(storageKey));
  const [current, setCurrent] = useState<Signatures>({});
  useEffect(() => localStorage.setItem(storageKey, JSON.stringify(marks)), [storageKey, marks]);

  const keyOf = (path: string) => `${target}:${path}`;
  const read = async (paths: string[]): Promise<Signatures> => {
    const found = await connection.request("git.signatures", { target, paths });
    return Object.fromEntries(Object.entries(found).map(([path, signature]) => [keyOf(path), signature]));
  };

  useEffect(() => {
    if (offline) return;
    // Quem saiu do diff perde a marca, para não aparecer como revisado em uma mudança futura.
    const present = new Set(files.map(({ path }) => keyOf(path)));
    const gone = Object.keys(marks).filter((key) => key.startsWith(`${target}:`) && !present.has(key));
    if (gone.length > 0) setMarks((all) => Object.fromEntries(Object.entries(all).filter(([key]) => !gone.includes(key))));
    const marked = files.map(({ path }) => path).filter((path) => keyOf(path) in marks);
    if (marked.length === 0) return;
    let active = true;
    read(marked).then((found) => active && setCurrent((all) => ({ ...all, ...found })), () => {});
    return () => void (active = false);
  }, [target, revision, offline]);

  return {
    statusOf(path: string): ReviewStatus {
      const mark = marks[keyOf(path)];
      const now = current[keyOf(path)];
      if (mark === undefined || now === undefined) return null;
      return mark === now ? "reviewed" : "changed";
    },
    async mark(paths: string[]) {
      const found = await read(paths);
      setCurrent((all) => ({ ...all, ...found }));
      setMarks((all) => ({ ...all, ...found }));
    },
    unmark(paths: string[]) {
      const keys = paths.map(keyOf);
      setMarks((all) => Object.fromEntries(Object.entries(all).filter(([key]) => !keys.includes(key))));
    },
  };
}
