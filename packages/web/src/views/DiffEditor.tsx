import { useEffect, useRef } from "react";
import type { Change } from "@studio/server/protocol";
import { offerDiscardChange } from "../discardChange.ts";
import { editorOptions, markLines, offerOpenLine, updateText, watchLineNumbers, type Inset, type LineMark, type LineSelection } from "../editor.ts";
import { monaco } from "../monaco.ts";
import { offerCodeNavigation, revealCode, type CodeJump, type CodeSource, type NavigateCode } from "../codeNavigation.ts";
import { Resizer } from "../Resizer.tsx";

type Props = {
  path: string;
  original: string;
  modified: string;
  /** Chamado ao clicar ou arrastar sobre os números das linhas. */
  onSelectLines?: (selection: LineSelection) => void;
  /** Recebe a linha do lado depois. Ausente quando o arquivo não pode ser aberto. */
  onOpenLine?: ((line: number) => void) | undefined;
  navigation?: { original: CodeSource | null; modified: CodeSource | null; run: NavigateCode; jump: CodeJump | null };
  onDiscardChange?: ((change: Change) => void) | undefined;
  /** Linhas comentadas. */
  marks?: LineMark[];
  inset?: Inset | null;
  /** Uma coluna só, com as linhas removidas acima das adicionadas. */
  unified?: boolean;
};

/** Linha do lado depois que corresponde a `line` do lado antes. */
function toModifiedLine(changes: monaco.editor.ILineChange[], line: number): number {
  let offset = 0;
  for (const change of changes) {
    const { originalStartLineNumber: start, originalEndLineNumber: end, modifiedStartLineNumber: newStart, modifiedEndLineNumber: newEnd } = change;
    // O fim é 0 quando não há linhas desse lado; o início é, então, a linha anterior à mudança.
    if (line < start || (end === 0 && line === start)) break;
    if (line <= end) return newEnd === 0 ? Math.max(newStart, 1) : Math.min(newStart + line - start, newEnd);
    offset = (newEnd || newStart) - (end || start);
  }
  return line + offset;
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
  const isOriginalHidden = () => original.getLayoutInfo().contentWidth < 100;
  let wasHidden = isOriginalHidden();
  const mainEditor = () => (side === "original" && !wasHidden ? original : modified);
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
    const editor = mainEditor();
    const other = editor === original ? modified : original;
    const line = Math.min(endLine, editor.getModel()?.getLineCount() ?? 1);
    const otherLine = lineAtTop(other, editor.getTopForLineNumber(line));
    open(editor, line, (top) => { box.style.transform = `translateY(${top}px)`; });
    if (!wasHidden) open(other, otherLine);
  };
  // Mover o cursor também expande a linha, se ela estiver em um trecho recolhido.
  const reveal = () => {
    const editor = mainEditor();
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
  const layoutChanges = original.onDidLayoutChange(() => {
    if (wasHidden === isOriginalHidden()) return;
    wasHidden = !wasHidden;
    update(reveal);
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
    layoutChanges.dispose();
    close();
  };
}

export default function DiffEditor({ path, original, modified, onSelectLines, onOpenLine, onDiscardChange, marks, inset, navigation, unified = false }: Props) {
  const insetBox = useRef<HTMLDivElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const before = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneDiffEditor>(null);
  const selectLines = useRef(onSelectLines);
  const openLine = useRef(onOpenLine);
  const discardChange = useRef(onDiscardChange);
  const runNavigation = useRef(navigation?.run);

  useEffect(() => {
    selectLines.current = onSelectLines;
    openLine.current = onOpenLine;
    discardChange.current = onDiscardChange;
    runNavigation.current = navigation?.run;
  });

  useEffect(() => {
    const instance = monaco.editor.createDiffEditor(container.current!, {
      ...editorOptions,
      hideUnchangedRegions: { enabled: true },
      renderSideBySide: !unified,
      // O lado depois vem sem a margem do botão de abrir o VS Code.
      glyphMargin: !unified,
      renderSideBySideInlineBreakpoint: 600,
      enableSplitViewResizing: false,
      // Com a barra horizontal em um lado só, os dois teriam alturas diferentes e o Monaco desalinharia os números.
      scrollbar: { ignoreHorizontalScrollbarInContentHeight: true },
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

  // A divisória do Monaco não guarda a posição; ele só acompanha a largura de `before`.
  useEffect(() => {
    const box = before.current;
    if (!box) return;
    const observer = new ResizeObserver(() => {
      if (box.offsetWidth > 0) editor.current?.updateOptions({ splitViewDefaultRatio: box.offsetWidth / box.parentElement!.offsetWidth });
    });
    observer.observe(box);
    observer.observe(box.parentElement!);
    return () => observer.disconnect();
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

  const originalPath = navigation?.original?.path;
  const originalVersion = navigation?.original?.version;
  const modifiedPath = navigation?.modified?.path;
  const modifiedVersion = navigation?.modified?.version;
  useEffect(() => {
    const instance = editor.current!;
    const disposers: (() => void)[] = [];
    const run: NavigateCode = (lookup) => runNavigation.current?.(lookup);
    if (originalPath && originalVersion) {
      disposers.push(offerCodeNavigation(instance.getOriginalEditor(), { path: originalPath, version: originalVersion }, run));
    }
    if (modifiedPath && modifiedVersion) {
      disposers.push(offerCodeNavigation(instance.getModifiedEditor(), { path: modifiedPath, version: modifiedVersion }, run));
    }
    return () => disposers.forEach((dispose) => dispose());
  }, [originalPath, originalVersion, modifiedPath, modifiedVersion, unified]);

  const jump = navigation?.jump;
  useEffect(() => {
    if (!jump) return;
    const instance = editor.current!;
    const target = jump.path === originalPath && jump.version === originalVersion ? instance.getOriginalEditor()
      : jump.path === modifiedPath && jump.version === modifiedVersion ? instance.getModifiedEditor() : null;
    if (!target) return;
    if (instance.getLineChanges() !== null) return revealCode(target, jump);
    // Os trechos são recolhidos quando o diff fica pronto, e o cursor só expande o dele depois disso.
    let frame = 0;
    const firstDiff = instance.onDidUpdateDiff(() => {
      firstDiff.dispose();
      frame = requestAnimationFrame(() => revealCode(target, jump));
    });
    return () => {
      firstDiff.dispose();
      cancelAnimationFrame(frame);
    };
  }, [jump, originalPath, originalVersion, modifiedPath, modifiedVersion, unified]);

  useEffect(() => {
    if (!marks) return;
    const collections = [
      markLines(editor.current!.getOriginalEditor(), "original", marks),
      markLines(editor.current!.getModifiedEditor(), "modified", marks),
    ];
    return () => collections.forEach((collection) => collection.clear());
  }, [marks, path, original, modified]);

  const canOpen = onOpenLine !== undefined;
  useEffect(() => {
    if (!canOpen) return;
    const instance = editor.current!;
    const undo = [
      offerOpenLine(instance.getOriginalEditor(), (line) => openLine.current?.(toModifiedLine(instance.getLineChanges() ?? [], line))),
      offerOpenLine(instance.getModifiedEditor(), (line) => openLine.current?.(line)),
    ];
    return () => undo.forEach((run) => run());
  }, [canOpen, path, unified]);

  const canDiscard = onDiscardChange !== undefined;
  useEffect(() => {
    if (canDiscard) return offerDiscardChange(editor.current!, container.current!, (change) => discardChange.current?.(change));
  }, [canDiscard, path, unified]);

  const insetSide = inset?.lines.side;
  const insetLine = inset?.lines.endLine;
  useEffect(() => {
    if (insetSide === undefined || insetLine === undefined) return;
    return placeInset(editor.current!, insetBox.current!, insetSide, insetLine);
  }, [path, insetSide, insetLine]);

  return (
    <div className="diff-editor">
      <div className="monaco" ref={container} />
      {!unified && (
        <div className="split">
          <div className="before" ref={before}><Resizer name="before" label="Largura do lado Antes" edge="right" relative /></div>
        </div>
      )}
      {inset && <div className="inset" ref={insetBox}>{inset.content}</div>}
    </div>
  );
}
