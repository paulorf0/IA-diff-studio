/** `start` conta a partir de 0. Sem `lines`, é o ponto em que as do outro lado foram postas ou tiradas. */
type Side = { start: number; lines: string[] };

/** Um trecho do diff, com as linhas como apareceram na tela. */
export type Change = { before: Side; after: Side };

type Line = { text: string; eol: string };

/** Em latin1 cada byte é um caractere, então um arquivo que não esteja em UTF-8 volta igual. */
const parse = (content: Buffer): Line[] => content.toString("latin1").split("\n").map((raw, index, all) => {
  if (index === all.length - 1) return { text: raw, eol: "" };
  return raw.endsWith("\r") ? { text: raw.slice(0, -1), eol: "\r\n" } : { text: raw, eol: "\n" };
});

const readable = ({ text }: Line) => Buffer.from(text, "latin1").toString("utf8").replace(/^\uFEFF/, "");

function find(lines: Line[], side: Side): Line[] {
  const found = lines.slice(side.start, side.start + side.lines.length);
  const isSame = side.start <= lines.length && found.length === side.lines.length && found.every((line, index) => readable(line) === side.lines[index]);
  if (!isSame) throw new Error("o arquivo mudou; confira o trecho de novo");
  return found;
}

/** `modified` com o trecho de volta ao que era em `original`. O resto, inclusive as quebras de linha, não muda. */
export function revertChange(original: Buffer, modified: Buffer, { before, after }: Change): Buffer {
  const originalLines = parse(original);
  const lines = parse(modified);
  const restored = find(originalLines, before);
  find(lines, after);
  const eol = lines[0]!.eol || originalLines[0]!.eol || "\n";
  const result = [
    ...lines.slice(0, after.start),
    ...restored.map(({ text }) => ({ text, eol })),
    ...lines.slice(after.start + after.lines.length),
  ];
  return Buffer.from(result.map((line, index) => (index === result.length - 1 ? line.text : line.text + (line.eol || eol))).join(""), "latin1");
}
