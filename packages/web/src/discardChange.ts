import type { Change } from "@studio/server/protocol";
import { monaco } from "./monaco.ts";

const LABEL = "Recusar trecho";

/** No Monaco, o fim é 0 quando não há linhas desse lado; o início é, então, a linha anterior à mudança. */
function toSide(editor: monaco.editor.ICodeEditor, start: number, end: number): Change["before"] {
  if (end === 0) return { start, lines: [] };
  const model = editor.getModel()!;
  return { start: start - 1, lines: Array.from({ length: end - start + 1 }, (_, index) => model.getLineContent(start + index)) };
}

const contains = (start: number, end: number, line: number) => (end === 0 ? line === start || line === start + 1 : line >= start && line <= end);

/** Mostra um botão no trecho sob o mouse e põe a mesma opção no menu do botão direito; os dois pedem confirmação. Devolve a função que desfaz. */
export function offerDiscardChange(diffEditor: monaco.editor.IStandaloneDiffEditor, container: HTMLElement, onDiscard: (change: Change) => void) {
  const original = diffEditor.getOriginalEditor();
  const modified = diffEditor.getModifiedEditor();
  let shown: monaco.editor.ILineChange | undefined;
  /** Enquanto espera a resposta, o mouse pode passar por outros trechos sem trocar o escolhido. */
  let confirming = false;

  const discard = (line: monaco.editor.ILineChange) => onDiscard({
    before: toSide(original, line.originalStartLineNumber, line.originalEndLineNumber),
    after: toSide(modified, line.modifiedStartLineNumber, line.modifiedEndLineNumber),
  });
  /** Os dois lados ficam alinhados, então a altura no lado depois vale para ambos. */
  const areaOf = ({ modifiedStartLineNumber: start, modifiedEndLineNumber: end }: monaco.editor.ILineChange) => {
    const next = (end || start) + 1;
    const isLast = next > modified.getModel()!.getLineCount();
    const before = start === 0 ? 0 : modified.getBottomForLineNumber(start);
    return {
      top: end === 0 ? before : modified.getTopForLineNumber(start, true),
      bottom: isLast ? modified.getContentHeight() : modified.getTopForLineNumber(next),
    };
  };

  const box = document.createElement("div");
  box.className = "discard-change";
  box.hidden = true;
  container.append(box);
  const hide = () => {
    box.hidden = true;
    shown = undefined;
    confirming = false;
  };
  const addButton = (label: string, className: string, onClick: () => void) => {
    const button = document.createElement("button");
    button.className = `button ${className}`;
    button.textContent = label;
    // O segundo clique de um clique duplo cairia no botão de confirmar.
    button.addEventListener("click", ({ detail }) => detail < 2 && onClick());
    box.append(button);
    return button;
  };
  const show = (line: monaco.editor.ILineChange) => {
    shown = line;
    box.style.top = `${Math.max(areaOf(line).top - modified.getScrollTop(), 0)}px`;
    box.hidden = false;
    box.replaceChildren();
    if (confirming) {
      addButton("Confirmar recusa", "danger", () => {
        discard(line);
        hide();
      });
      addButton("Cancelar", "", hide).focus();
    } else addButton(LABEL, "", () => confirm(line));
  };
  const confirm = (line: monaco.editor.ILineChange) => {
    confirming = true;
    show(line);
  };
  const onMove = ({ clientY }: MouseEvent) => {
    if (confirming) return;
    const y = clientY - container.getBoundingClientRect().top + modified.getScrollTop();
    const line = diffEditor.getLineChanges()?.find((item) => {
      const { top, bottom } = areaOf(item);
      return y >= top && y < bottom;
    });
    if (!line) hide();
    else if (line !== shown) show(line);
  };
  const onLeave = () => !confirming && hide();
  const onKeyDown = ({ key }: KeyboardEvent) => key === "Escape" && hide();
  container.addEventListener("mousemove", onMove);
  container.addEventListener("mouseleave", onLeave);
  box.addEventListener("keydown", onKeyDown);

  const addAction = (editor: monaco.editor.IStandaloneCodeEditor, isInside: (line: monaco.editor.ILineChange, lineNumber: number) => boolean) =>
    editor.addAction({
      id: "recusar-trecho",
      label: LABEL,
      contextMenuGroupId: "navigation",
      run: () => {
        const lineNumber = editor.getPosition()?.lineNumber ?? 1;
        const line = diffEditor.getLineChanges()?.find((item) => isInside(item, lineNumber));
        if (line) confirm(line);
      },
    });
  const listeners = [
    diffEditor.onDidUpdateDiff(hide),
    modified.onDidScrollChange(hide),
    addAction(original, (item, line) => contains(item.originalStartLineNumber, item.originalEndLineNumber, line)),
    addAction(modified, (item, line) => contains(item.modifiedStartLineNumber, item.modifiedEndLineNumber, line)),
  ];
  return () => {
    listeners.forEach((listener) => listener.dispose());
    container.removeEventListener("mousemove", onMove);
    container.removeEventListener("mouseleave", onLeave);
    box.remove();
  };
}
