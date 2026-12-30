import "monaco-editor/features/diffEditor/register.js";
import "monaco-editor/features/find/register.js";
import "monaco-editor/features/folding/register.js";
import "monaco-editor/features/contextmenu/register.js";
import "monaco-editor/features/clipboard/register.js";
import "monaco-editor/features/hover/register.js";
import "monaco-editor/languages/definitions/register.all.js";
import * as monaco from "monaco-editor/editor/editor.api.js";
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker";

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };

// Só o realce de cores; o suporte completo a JSON do Monaco também validaria o arquivo.
monaco.languages.register({ id: "json", extensions: [".json", ".jsonc", ".webmanifest"] });
monaco.languages.setMonarchTokensProvider("json", {
  tokenizer: {
    root: [
      [/"(?:[^"\\]|\\.)*"(?=\s*:)/, "type"],
      [/"(?:[^"\\]|\\.)*"/, "string"],
      [/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/, "number"],
      [/\b(?:true|false|null)\b/, "keyword"],
      [/\/\/.*$/, "comment"],
    ],
  },
});

// As cores repetem as de styles.css, porque o Monaco não lê variáveis CSS.
monaco.editor.defineTheme("studio", {
  base: "vs-dark",
  inherit: true,
  rules: [
    { token: "", foreground: "dcdfe3" },
    { token: "keyword", foreground: "cba6ec" },
    { token: "string", foreground: "e3bb78" },
    { token: "number", foreground: "e3bb78" },
    { token: "type", foreground: "74cbcd" },
    { token: "tag", foreground: "74cbcd" },
    { token: "attribute.name", foreground: "a3bdf2" },
    { token: "attribute.value", foreground: "e3bb78" },
    { token: "comment", foreground: "a7aeb7", fontStyle: "italic" },
  ],
  colors: {
    "editor.background": "#1b1d20",
    "editor.foreground": "#dcdfe3",
    "editor.selectionBackground": "#6cb0f550",
    "editorLineNumber.foreground": "#a7aeb7",
    "editorLineNumber.activeForeground": "#dcdfe3",
    "editorWidget.background": "#232629",
    "editorWidget.border": "#3a3f45",
    ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((level) => [`editorBracketHighlight.foreground${level}`, "#dcdfe3"])),
    "focusBorder": "#6cb0f5",
    "diffEditor.border": "#3a3f45",
    "diffEditor.diagonalFill": "#00000000",
    // Transparentes, para não esconder a seleção.
    "diffEditor.insertedLineBackground": "#1b9b342b",
    "diffEditor.insertedTextBackground": "#7fd0911a",
    "diffEditor.removedLineBackground": "#d7342c2b",
    "diffEditor.removedTextBackground": "#f49a9222",
    "diffEditor.unchangedRegionBackground": "#232629",
    "diffEditor.unchangedRegionForeground": "#a7aeb7",
    "diffEditor.unchangedRegionShadow": "#00000000",
    "diffEditorOverview.insertedForeground": "#7fd091",
    "diffEditorOverview.removedForeground": "#f49a92",
  },
});
monaco.editor.setTheme("studio");

export { monaco };
