import { useEffect, useRef, type ReactNode } from "react";
import { monaco } from "../monaco.ts";

export type LineSelection = { side: "original" | "modified"; startLine: number; endLine: number; code: string };

export type LineMark = { lines: LineSelection; text: string };

/** Conteúdo encaixado logo abaixo de uma linha, na largura dos dois lados. */
export type Inset = { lines: LineSelection; content: ReactNode };

type Props = {
  path: string;
  original: string;
  modified: string;
  /** Chamado ao clicar ou arrastar sobre os números das linhas. */
  onSelectLines?: (selection: LineSelection) => void;
  /** Linhas comentadas. */
  marks?: LineMark[];
  inset?: Inset | null;
  /** Uma coluna só, com as linhas removidas acima das adicionadas. */
  unified?: boolean;
};

function watchLineNumbers(
  editor: monaco.editor.ICodeEditor,
  side: LineSelection["side"],
  onSelect: (selection: LineSelection) => void,
) {
  editor.onMouseUp(({ target }) => {
    const selection = editor.getSelection();
    const model = editor.getModel();
    if (target.type !== monaco.editor.MouseTargetType.GUTTER_LINE_NUMBERS || !selection || !model) return;
    const { startLineNumber: startLine, endLineNumber, endColumn } = selection;
    // O Monaco seleciona até o começo da linha seguinte.
    const endLine = endColumn === 1 && endLineNumber > startLine ? endLineNumber - 1 : endLineNumber;
    const range = new monaco.Range(startLine, 1, endLine, model.getLineMaxColumn(endLine));
    onSelect({ side, startLine, endLine, code: model.getValueInRange(range) });
  });
}

/** Se o código já mudou, não destaca: a linha não seria mais a comentada. */
function markLines(editor: monaco.editor.ICodeEditor, side: LineSelection["side"], marks: LineMark[]) {
  const model = editor.getModel();
  const decorations = marks.flatMap(({ lines, text }) => {
    if (!model || lines.side !== side || lines.endLine > model.getLineCount()) return [];
    const range = new monaco.Range(lines.startLine, 1, lines.endLine, model.getLineMaxColumn(lines.endLine));
    if (model.getValueInRange(range) !== lines.code) return [];
    return [{ range, options: { isWholeLine: true, lineNumberClassName: "commented-number", hoverMessage: { value: text } } }];
  });
  return editor.createDecorationsCollection(decorations);
}

/** Última linha que começa na mesma altura que `top` ou acima dela. */
function lineAtTop(editor: monaco.editor.ICodeEditor, top: number): number {
  let first = 1;
  let last = editor.getModel()?.getLineCount() ?? 1;
  while (first < last) {
    const middle = Math.ceil((first + last) / 2);
    if (editor.getTopForLineNumber(middle) <= top) first = middle;
    else last = middle - 1;
  }
  return first;
}

/** Abre espaço nos dois lados do diff e mantém `box` sobre ele. Devolve a função que desfaz. */
function placeInset(diffEditor: monaco.editor.IStandaloneDiffEditor, box: HTMLElement, side: LineSelection["side"], endLine: number) {
  const original = diffEditor.getOriginalEditor();
  const modified = diffEditor.getModifiedEditor();
  // Com pouca largura, o Monaco usa uma coluna só e esconde o lado original.
  const isOriginalHidden = original.getLayoutInfo().contentWidth < 100;
  const editor = side === "original" && !isOriginalHidden ? original : modified;
  const other = editor === original ? modified : original;
  let undo: (() => void)[] = [];

  const open = (target: monaco.editor.ICodeEditor, line: number, onDomNodeTop?: (top: number) => void) => {
    const domNode = document.createElement("div");
    let id = "";
    target.changeViewZones((zones) => {
      id = zones.addZone({ afterLineNumber: line, heightInPx: box.offsetHeight, domNode, ...(onDomNodeTop && { onDomNodeTop }) });
    });
    undo.push(() => target.changeViewZones((zones) => zones.removeZone(id)));
  };
  const close = () => {
    undo.forEach((run) => run());
    undo = [];
  };
  const place = () => {
    close();
    const line = Math.min(endLine, editor.getModel()?.getLineCount() ?? 1);
    const otherLine = lineAtTop(other, editor.getTopForLineNumber(line));
    open(editor, line, (top) => { box.style.transform = `translateY(${top}px)`; });
    if (!isOriginalHidden) open(other, otherLine);
  };
  // Mover o cursor também expande a linha, se ela estiver em um trecho recolhido.
  const reveal = () => {
    editor.setPosition({ lineNumber: endLine, column: 1 });
    editor.revealLineInCenterIfOutsideViewport(endLine);
  };

  let hasDiff = diffEditor.getLineChanges() !== null;
  reveal();
  place();
  let frame = 0;
  const update = (after?: () => void) => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      after?.();
      place();
    });
  };
  // O diff alinha os lados e recolhe trechos, então a posição da caixa pode mudar.
  const diffUpdates = diffEditor.onDidUpdateDiff(() => {
    update(hasDiff ? undefined : reveal);
    hasDiff = true;
  });
  let height = box.offsetHeight;
  const resize = new ResizeObserver(() => {
    if (height === box.offsetHeight) return;
    height = box.offsetHeight;
    update();
  });
  resize.observe(box);

  return () => {
    cancelAnimationFrame(frame);
    resize.disconnect();
    diffUpdates.dispose();
    close();
  };
}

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

export default function DiffEditor({ path, original, modified, onSelectLines, marks, inset, unified = false }: Props) {
  const insetBox = useRef<HTMLDivElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneDiffEditor>(null);
  const selectLines = useRef(onSelectLines);

  useEffect(() => {
    selectLines.current = onSelectLines;
  });

  useEffect(() => {
    const instance = monaco.editor.createDiffEditor(container.current!, {
      automaticLayout: true,
      readOnly: true,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      hideUnchangedRegions: { enabled: true },
      renderSideBySide: !unified,
      renderSideBySideInlineBreakpoint: 600,
      enableSplitViewResizing: false,
      fontFamily: "Consolas, 'SF Mono', Menlo, monospace",
      fontSize: 13,
      lineHeight: 20,
      renderLineHighlight: "none",
      // Com a barra horizontal em um lado só, os dois teriam alturas diferentes e o Monaco desalinharia os números.
      scrollbar: { ignoreHorizontalScrollbarInContentHeight: true },
      padding: { bottom: 12 },
    });
    editor.current = instance;
    watchLineNumbers(instance.getOriginalEditor(), "original", (lines) => selectLines.current?.(lines));
    watchLineNumbers(instance.getModifiedEditor(), "modified", (lines) => selectLines.current?.(lines));
    return () => {
      const model = instance.getModel();
      instance.dispose();
      model?.original.dispose();
      model?.modified.dispose();
      editor.current = null;
    };
  }, [unified]);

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

  useEffect(() => {
    if (!marks) return;
    const collections = [
      markLines(editor.current!.getOriginalEditor(), "original", marks),
      markLines(editor.current!.getModifiedEditor(), "modified", marks),
    ];
    return () => collections.forEach((collection) => collection.clear());
  }, [marks, path, original, modified]);

  const insetSide = inset?.lines.side;
  const insetLine = inset?.lines.endLine;
  useEffect(() => {
    if (insetSide === undefined || insetLine === undefined) return;
    return placeInset(editor.current!, insetBox.current!, insetSide, insetLine);
  }, [path, insetSide, insetLine]);

  return (
    <div className="diff-editor">
      <div className="monaco" ref={container} />
      {inset && <div className="inset" ref={insetBox}>{inset.content}</div>}
    </div>
  );
}
