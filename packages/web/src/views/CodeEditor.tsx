import { useEffect, useRef } from "react";
import { editorOptions, markLines, offerOpenLine, updateText, watchLineNumbers, type Inset, type LineMark, type LineSelection } from "../editor.ts";
import { monaco } from "../monaco.ts";

/** Abre espaço abaixo da linha e mantém `box` sobre ele. Devolve a função que desfaz. */
function placeInset(editor: monaco.editor.ICodeEditor, box: HTMLElement, line: number) {
  const domNode = document.createElement("div");
  let zone: string | null = null;
  const remove = (zones: monaco.editor.IViewZoneChangeAccessor) => {
    if (zone !== null) zones.removeZone(zone);
    zone = null;
  };
  const place = () => editor.changeViewZones((zones) => {
    remove(zones);
    zone = zones.addZone({
      afterLineNumber: Math.min(line, editor.getModel()?.getLineCount() ?? 1),
      heightInPx: box.offsetHeight,
      domNode,
      onDomNodeTop: (top) => { box.style.transform = `translateY(${top}px)`; },
    });
  });
  place();
  editor.revealLineInCenterIfOutsideViewport(line);
  const resize = new ResizeObserver(place);
  resize.observe(box);
  return () => {
    resize.disconnect();
    editor.changeViewZones(remove);
  };
}

type Props = {
  path: string;
  text: string;
  /** Chamado ao clicar ou arrastar sobre os números das linhas. */
  onSelectLines: (selection: LineSelection) => void;
  onOpenLine: (line: number) => void;
  /** Linhas comentadas. */
  marks: LineMark[];
  inset: Inset | null;
};

/** O arquivo inteiro, sem comparação. */
export function CodeEditor({ path, text, onSelectLines, onOpenLine, marks, inset }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const insetBox = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor>(null);
  const selectLines = useRef(onSelectLines);
  const openLine = useRef(onOpenLine);

  useEffect(() => {
    selectLines.current = onSelectLines;
    openLine.current = onOpenLine;
  });

  useEffect(() => {
    const model = monaco.editor.createModel(text, undefined, monaco.Uri.from({ scheme: "studio", authority: crypto.randomUUID(), path: `/${path}` }));
    const instance = monaco.editor.create(container.current!, { ...editorOptions, glyphMargin: true, model });
    editor.current = instance;
    watchLineNumbers(instance, "modified", (lines) => selectLines.current(lines));
    offerOpenLine(instance, (line) => openLine.current(line));
    return () => {
      instance.dispose();
      model.dispose();
      editor.current = null;
    };
  }, [path]);

  useEffect(() => updateText(editor.current!.getModel()!, text), [path, text]);

  useEffect(() => {
    const collection = markLines(editor.current!, "modified", marks);
    return () => collection.clear();
  }, [path, text, marks]);

  const insetLine = inset?.lines.endLine;
  useEffect(() => {
    if (insetLine === undefined) return;
    return placeInset(editor.current!, insetBox.current!, insetLine);
  }, [path, insetLine]);

  return (
    <div className="diff-editor">
      <div className="monaco" ref={container} />
      {inset && <div className="inset" ref={insetBox}>{inset.content}</div>}
    </div>
  );
}
