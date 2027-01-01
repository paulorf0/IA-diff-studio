import type { CodeLocation, CodeResult, CodeVersion } from "@studio/server/protocol";
import { monaco } from "./monaco.ts";

export type CodeSource = { path: string; version: CodeVersion };
export type CodeJump = CodeLocation & { version: CodeVersion };
export type CodeTab = keyof CodeResult;
/** O nome consultado, onde ele está e a aba em que a tela abre. */
export type CodeLookup = { name: string; at: CodeJump; tab: CodeTab };
export type NavigateCode = (lookup: CodeLookup) => void;

const actions: { tab: CodeTab; label: string; key: number }[] = [
  { tab: "definition", label: "Ver definição", key: monaco.KeyCode.F12 },
  { tab: "references", label: "Ver referências", key: monaco.KeyMod.Shift | monaco.KeyCode.F12 },
  { tab: "callers", label: "Ver quem chama", key: monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyH },
];

const supportsNavigation = (path: string) => /\.(?:[cm]?[jt]s|[jt]sx)$/i.test(path);

/** Consulta o nome sob o cursor pelo menu do botão direito, pelo teclado ou com Ctrl+clique. Devolve a função que desfaz. */
export function offerCodeNavigation(editor: monaco.editor.IStandaloneCodeEditor, source: CodeSource, navigate: NavigateCode) {
  if (!supportsNavigation(source.path)) return () => {};
  const link = editor.createDecorationsCollection();
  const onName = editor.createContextKey<boolean>("studioOnName", false);
  const wordAt = (position: monaco.IPosition | null) => position && editor.getModel()?.getWordAtPosition(position);
  const look = (tab: CodeTab, position: monaco.IPosition | null) => {
    const word = wordAt(position);
    if (position && word) navigate({ name: word.word, at: { ...source, line: position.lineNumber, column: word.startColumn }, tab });
  };
  const isOverLink = ({ event, target }: monaco.editor.IEditorMouseEvent) =>
    (event.ctrlKey || event.metaKey) && target.type === monaco.editor.MouseTargetType.CONTENT_TEXT;
  const listeners = [
    ...actions.map(({ tab, label, key }, index) => editor.addAction({
      id: `studio.code.${tab}`,
      label,
      keybindings: [key],
      precondition: "studioOnName",
      contextMenuGroupId: "navigation",
      contextMenuOrder: index,
      run: () => look(tab, editor.getPosition()),
    })),
    editor.onDidChangeCursorPosition(({ position }) => onName.set(Boolean(wordAt(position)))),
    editor.onMouseMove((event) => {
      const { position } = event.target;
      const word = isOverLink(event) ? wordAt(position) : null;
      if (!position || !word) return link.clear();
      const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
      link.set([{ range, options: { inlineClassName: "code-link" } }]);
    }),
    editor.onMouseLeave(() => link.clear()),
    editor.onMouseUp((event) => {
      if (!event.event.leftButton || !isOverLink(event) || !editor.getSelection()?.isEmpty()) return;
      link.clear();
      look("references", event.target.position);
    }),
  ];
  return () => {
    listeners.forEach((listener) => listener.dispose());
    link.clear();
  };
}

/** Seleciona o nome na posição e o leva ao centro da tela. */
export function revealCode(editor: monaco.editor.ICodeEditor, { line, column }: CodeLocation) {
  const model = editor.getModel();
  if (!model) return;
  const position = model.validatePosition({ lineNumber: line, column });
  const end = model.getWordAtPosition(position)?.endColumn ?? position.column;
  editor.setSelection(new monaco.Range(position.lineNumber, position.column, position.lineNumber, end));
  editor.revealPositionInCenter(position);
  editor.focus();
}
