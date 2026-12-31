import type { ReactNode } from "react";
import { monaco } from "./monaco.ts";

export type LineSelection = { side: "original" | "modified"; startLine: number; endLine: number; code: string };

export type LineMark = { lines: LineSelection; text: string };

/** Conteúdo encaixado logo abaixo de uma linha, na largura dos dois lados. */
export type Inset = { lines: LineSelection; content: ReactNode };

export const editorOptions = {
  automaticLayout: true,
  readOnly: true,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  fontFamily: "Consolas, 'SF Mono', Menlo, monospace",
  fontSize: 13,
  lineHeight: 20,
  renderLineHighlight: "none",
  padding: { bottom: 12 },
} satisfies monaco.editor.IEditorOptions & monaco.editor.IGlobalEditorOptions;

export function watchLineNumbers(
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
export function markLines(editor: monaco.editor.ICodeEditor, side: LineSelection["side"], marks: LineMark[]) {
  const model = editor.getModel();
  const decorations = marks.flatMap(({ lines, text }) => {
    if (!model || lines.side !== side || lines.endLine > model.getLineCount()) return [];
    const range = new monaco.Range(lines.startLine, 1, lines.endLine, model.getLineMaxColumn(lines.endLine));
    if (model.getValueInRange(range) !== lines.code) return [];
    return [{ range, options: { isWholeLine: true, lineNumberClassName: "commented-number", hoverMessage: { value: text } } }];
  });
  return editor.createDecorationsCollection(decorations);
}

/** Troca só o trecho diferente; trocar tudo perderia a rolagem e os trechos recolhidos. */
export function updateText(model: monaco.editor.ITextModel, text: string) {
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
