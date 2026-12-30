import { useEffect, useRef } from "react";
import { monaco } from "../monaco.ts";

type Props = { path: string; original: string; modified: string };

/** Troca só o trecho diferente; trocar tudo perderia a rolagem e os trechos recolhidos. */
function updateText(model: monaco.editor.ITextModel, text: string) {
  const current = model.getValue();
  if (current === text) return;
  const limit = Math.min(current.length, text.length);
  let start = 0;
  while (start < limit && current[start] === text[start]) start++;
  let end = 0;
  while (end < limit - start && current[current.length - 1 - end] === text[text.length - 1 - end]) end++;
  const range = monaco.Range.fromPositions(model.getPositionAt(start), model.getPositionAt(current.length - end));
  model.applyEdits([{ range, text: text.slice(start, text.length - end) }]);
}

export function DiffEditor({ path, original, modified }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneDiffEditor>(null);

  useEffect(() => {
    const instance = monaco.editor.createDiffEditor(container.current!, {
      automaticLayout: true,
      readOnly: true,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      hideUnchangedRegions: { enabled: true },
      renderSideBySide: true,
    });
    editor.current = instance;
    return () => {
      const model = instance.getModel();
      instance.dispose();
      model?.original.dispose();
      model?.modified.dispose();
      editor.current = null;
    };
  }, []);

  useEffect(() => {
    const instance = editor.current!;
    const current = instance.getModel();
    if (current?.modified.uri.path === `/${path}`) {
      updateText(current.original, original);
      updateText(current.modified, modified);
      return;
    }
    const create = (side: string, text: string) =>
      monaco.editor.createModel(text, undefined, monaco.Uri.from({ scheme: "studio", authority: `${side}-${crypto.randomUUID()}`, path: `/${path}` }));
    instance.setModel({ original: create("antes", original), modified: create("depois", modified) });
    current?.original.dispose();
    current?.modified.dispose();
  }, [path, original, modified]);

  return <div className="editor" ref={container} />;
}
