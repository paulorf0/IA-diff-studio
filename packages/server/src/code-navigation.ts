import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { runGit, type GitRepo, type Repo } from "./git.ts";

export type CodeVersion = "worktree" | "index" | "head";
export type CodeLocation = { path: string; line: number; column: number };
/** `text` é a linha do código, separada no nome encontrado; `within`, a função ou classe em volta. */
export type CodeMatch = CodeLocation & {
  text: { before: string; name: string; after: string };
  within: { name: string; line: number; column: number } | null;
};
/** `callers` são as referências que chamam o símbolo; `calls`, as funções que ele chama. */
export type CodeResult = Record<"definition" | "references" | "callers" | "calls", CodeMatch[]>;

const sourceFile = /\.(?:[cm]?[jt]s|[jt]sx)$/i;
const maxFileBytes = 2 * 1024 * 1024;
const maxTextAround = 200;
const canonical = ts.sys.useCaseSensitiveFileNames ? (name: string) => name : (name: string) => name.toLowerCase();
const slash = (name: string) => name.replaceAll(path.sep, "/");
const normalize = (name: string) => slash(path.resolve(name));
const normalizeText = (text: string) => text.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n");

function placeOf(source: ts.SourceFile, offset: number) {
  const { line, character } = source.getLineAndCharacterOfPosition(offset);
  return { line: line + 1, column: character + 1 };
}

function lineText(source: ts.SourceFile, { start, length }: ts.TextSpan): CodeMatch["text"] {
  const starts = source.getLineStarts();
  const line = source.getLineAndCharacterOfPosition(start).line;
  const end = starts[line + 1] ?? source.text.length;
  return {
    before: source.text.slice(starts[line], start).trimStart().slice(-maxTextAround),
    name: source.text.slice(start, Math.min(start + length, end)).trimEnd(),
    after: source.text.slice(start + length, end).trimEnd().slice(0, maxTextAround),
  };
}

/** Os nós que contêm a posição, do mais interno ao arquivo. */
function nodesAt(source: ts.SourceFile, position: number): ts.Node[] {
  const nodes: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    if (position < node.getStart(source) || position >= node.end) return;
    nodes.unshift(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return nodes;
}

function enclosing(source: ts.SourceFile, position: number): CodeMatch["within"] {
  for (const node of nodesAt(source, position)) {
    const isNamed = ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isAccessor(node) || ts.isClassDeclaration(node);
    const holdsFunction = (ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node))
      && node.initializer !== undefined && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer));
    const name = isNamed || holdsFunction ? node.name : undefined;
    const start = name?.getStart(source);
    if (name && start !== undefined && start !== position) return { name: name.getText(source), ...placeOf(source, start) };
  }
  return null;
}

/** Se o nome na posição está sendo chamado: `nome()`, `x.nome()`, `new Nome()` ou `<Nome>`. */
function isCalled(source: ts.SourceFile, position: number): boolean {
  const [inner, ...parents] = nodesAt(source, position);
  let node = inner;
  for (const parent of parents) {
    const isSame = (ts.isPropertyAccessExpression(parent) && parent.name === node) || ts.isNonNullExpression(parent) || ts.isParenthesizedExpression(parent);
    if (!isSame) {
      if (ts.isCallExpression(parent) || ts.isNewExpression(parent) || ts.isDecorator(parent)) return parent.expression === node;
      if (ts.isTaggedTemplateExpression(parent)) return parent.tag === node;
      return ts.isJsxOpeningLikeElement(parent) && parent.tagName === node;
    }
    node = parent;
  }
  return false;
}

async function readBlobs(root: string, blobs: Map<string, string>) {
  const ids = [...new Set(blobs.values())];
  const texts = new Map<string, string>();
  if (ids.length === 0) return texts;
  const info = await runGit(root, ["cat-file", "--batch-check"], { input: `${ids.join("\n")}\n` });
  const small = info.toString("ascii").trimEnd().split("\n").flatMap((line) => {
    const [id, type, size] = line.split(" ");
    return id && type === "blob" && Number(size) <= maxFileBytes ? [id] : [];
  });
  if (small.length === 0) return texts;
  const output = await runGit(root, ["cat-file", "--batch"], { input: `${small.join("\n")}\n` });
  let offset = 0;
  for (const id of small) {
    const end = output.indexOf(10, offset);
    const header = output.toString("ascii", offset, end);
    const size = Number(header.slice(`${id} blob `.length));
    if (end < 0 || !header.startsWith(`${id} blob `) || !Number.isSafeInteger(size) || output[end + 1 + size] !== 10) {
      throw new Error("o Git devolveu um conteúdo inválido para a navegação");
    }
    const blob = output.subarray(end + 1, end + 1 + size);
    if (!blob.includes(0)) texts.set(id, normalizeText(blob.toString("utf8")));
    offset = end + size + 2;
  }
  return texts;
}

async function loadProject(repo: GitRepo, version: CodeVersion) {
  const root = normalize(repo.root);
  const isSource = (name: string) => !name.split("/").includes("node_modules") && (sourceFile.test(name) || /\.json$/i.test(name));
  const blobs = version === "worktree" ? null : await repo.sourceBlobs(version);
  const files = (blobs ? [...blobs.keys()] : await repo.files()).filter(isSource);
  const paths = new Map(files.map((name) => [canonical(`${root}/${name}`), name]));
  const texts = blobs && await readBlobs(root, new Map(files.map((name) => [name, blobs.get(name)!])));
  const contents = new Map<string, string | undefined>();
  const directories = new Set<string>();
  for (const file of paths.keys()) {
    for (let dir = path.posix.dirname(file); !directories.has(dir) && dir !== "."; dir = path.posix.dirname(dir)) {
      directories.add(dir);
      if (dir === canonical(root) || dir === "/") break;
    }
  }

  const readFile = (file: string): string | undefined => {
    const absolute = normalize(file);
    const relative = paths.get(canonical(absolute));
    if (relative === undefined) {
      return !canonical(absolute).startsWith(`${canonical(root)}/`) || absolute.includes("/node_modules/")
        ? ts.sys.readFile(absolute) : undefined;
    }
    if (!contents.has(relative)) {
      if (blobs) {
        contents.set(relative, texts?.get(blobs.get(relative)!));
      } else {
        const info = lstatSync(absolute, { throwIfNoEntry: false });
        const real = ts.sys.realpath?.(absolute) ?? absolute;
        const inside = canonical(normalize(real)).startsWith(`${canonical(root)}/`);
        const buffer = inside && info?.isFile() && info.size <= maxFileBytes ? readFileSync(absolute) : undefined;
        contents.set(relative, buffer && !buffer.includes(0) ? normalizeText(buffer.toString("utf8")) : undefined);
      }
    }
    return contents.get(relative);
  };
  const fileExists = (file: string) => readFile(file) !== undefined;
  const directoryExists = (dir: string) => directories.has(canonical(normalize(dir))) || ts.sys.directoryExists(dir);
  const services = new Map<string, ts.LanguageService>();
  const compiler = (file: string) => {
    let config: string | undefined;
    for (let dir = path.posix.dirname(file); canonical(dir).startsWith(canonical(root)); dir = path.posix.dirname(dir)) {
      config = [`${dir}/tsconfig.json`, `${dir}/jsconfig.json`].find(fileExists);
      if (config || canonical(dir) === canonical(root)) break;
    }
    const key = config ?? root;
    const existing = services.get(key);
    if (existing) return existing;
    const parsed = config && ts.getParsedCommandLineOfConfigFile(config, {}, {
      ...ts.sys, fileExists, directoryExists, readFile, readDirectory: () => [], onUnRecoverableConfigFileDiagnostic: () => {},
    });
    const options = {
      target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.NodeNext, jsx: ts.JsxEmit.Preserve,
      ...(parsed ? parsed.options : {}), allowJs: true, noEmit: true,
    };
    const service = ts.createLanguageService({
      getCompilationSettings: () => options,
      getCurrentDirectory: () => root,
      getDefaultLibFileName: ts.getDefaultLibFilePath,
      getScriptFileNames: () => files.filter((name) => sourceFile.test(name)).map((name) => `${root}/${name}`),
      getScriptSnapshot: (name) => {
        const text = readFile(name);
        return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
      },
      getScriptVersion: () => "0",
      useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
      fileExists, readFile, directoryExists,
      // Os pacotes do próprio repositório chegam por links em node_modules.
      realpath: (name) => ts.sys.realpath?.(name) ?? name,
      getDirectories: ts.sys.getDirectories,
    });
    services.set(key, service);
    return service;
  };
  const fileFor = (name: string) => {
    const file = `${root}/${name}`;
    if (paths.get(canonical(file)) !== name || !sourceFile.test(name) || !fileExists(file)) {
      throw new Error(`"${name}" não é um arquivo JavaScript ou TypeScript disponível nessa versão`);
    }
    return file;
  };
  return { compiler, fileFor, readFile, paths };
}

export function createCodeNavigation(workspace: Repo) {
  const projects = new Map<string, ReturnType<typeof loadProject>>();
  const locate = async (location: { path: string; version: CodeVersion }) => {
    const { repo, path: relative } = await workspace.locateFile(location.path);
    const key = `${repo.root}\0${location.version}`;
    const loaded = projects.get(key) ?? loadProject(repo, location.version);
    projects.set(key, loaded);
    const project = await loaded.catch((error: unknown) => {
      if (projects.get(key) === loaded) projects.delete(key);
      throw error;
    });
    return { ...project, file: project.fileFor(relative), prefix: location.path.slice(0, location.path.length - relative.length) };
  };
  return {
    invalidate: () => projects.clear(),
    async read(location: { path: string; version: CodeVersion }) {
      const { file, readFile } = await locate(location);
      return { type: "text" as const, text: readFile(file)! };
    },
    async query(location: CodeLocation & { version: CodeVersion }): Promise<CodeResult> {
      const { file, prefix, paths, compiler } = await locate(location);
      const service = compiler(file);
      const program = service.getProgram();
      const source = program?.getSourceFile(file);
      if (!source) return { definition: [], references: [], callers: [], calls: [] };
      const lines = source.getLineStarts();
      const start = lines[location.line - 1];
      const position = start === undefined ? -1 : start + location.column - 1;
      if (position < 0 || position >= (lines[location.line] ?? source.text.length + 1)) {
        throw new Error("a posição mudou; consulte o símbolo de novo");
      }
      type Found = { target: ts.SourceFile; offset: number; match: CodeMatch };
      const find = (spans: { fileName: string; textSpan: ts.TextSpan }[]): Found[] => {
        const found = new Map<string, Found>();
        for (const { fileName, textSpan } of spans) {
          const relative = paths.get(canonical(normalize(fileName)));
          const target = program?.getSourceFile(fileName);
          if (!relative || !sourceFile.test(relative) || !target) continue;
          const offset = textSpan.start;
          const match = { path: `${prefix}${relative}`, ...placeOf(target, offset), text: lineText(target, textSpan), within: enclosing(target, offset) };
          found.set(`${relative}:${offset}`, { target, offset, match });
        }
        return [...found.values()].sort(({ match: a }, { match: b }) =>
          (a.path === b.path ? a.line - b.line || a.column - b.column : a.path < b.path ? -1 : 1));
      };
      const matches = (found: Found[]) => found.map(({ match }) => match);
      const references = find(service.getReferencesAtPosition(file, position) ?? []);
      const calls = [service.prepareCallHierarchy(file, position) ?? []].flat()
        .flatMap((item) => service.provideCallHierarchyOutgoingCalls(item.file, item.selectionSpan.start))
        .map(({ to }) => ({ fileName: to.file, textSpan: to.selectionSpan }));
      return {
        definition: matches(find(service.getDefinitionAtPosition(file, position)?.slice() ?? [])),
        references: matches(references),
        callers: matches(references.filter(({ target, offset }) => isCalled(target, offset))),
        calls: matches(find(calls)),
      };
    },
  };
}
