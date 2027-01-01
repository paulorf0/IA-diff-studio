import { useEffect, useRef } from "react";
import type { CodeMatch, CodeVersion } from "@studio/server/protocol";
import { offerCodeNavigation, type NavigateCode } from "../codeNavigation.ts";
import { editorOptions } from "../editor.ts";
import { monaco } from "../monaco.ts";

type Props = { path: string; text: string; match: CodeMatch; version: CodeVersion; onNavigate: NavigateCode };

/** O arquivo de um resultado, parado na linha dele e sem tirar o foco da lista. */
export function CodePreview({ path, text, match, version, onNavigate }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor>(null);
  const navigate = useRef(onNavigate);

  useEffect(() => {
    navigate.current = onNavigate;
  });

  useEffect(() => {
    const model = monaco.editor.createModel(text, undefined, monaco.Uri.from({ scheme: "studio", authority: crypto.randomUUID(), path: `/${path}` }));
    const instance = monaco.editor.create(container.current!, { ...editorOptions, model });
    editor.current = instance;
    const undo = offerCodeNavigation(instance, { path, version }, (lookup) => navigate.current(lookup));
    return () => {
      undo();
      instance.dispose();
      model.dispose();
      editor.current = null;
    };
  }, [path, text, version]);

  useEffect(() => {
    const { line, column, text: { name } } = match;
    const marks = editor.current!.createDecorationsCollection([
      { range: new monaco.Range(line, 1, line, 1), options: { isWholeLine: true, className: "code-match-line" } },
      { range: new monaco.Range(line, column, line, column + name.length), options: { className: "code-match" } },
    ]);
    editor.current!.revealLineInCenter(line);
    return () => marks.clear();
  }, [path, text, version, match]);

  return <div className="monaco" ref={container} />;
}
