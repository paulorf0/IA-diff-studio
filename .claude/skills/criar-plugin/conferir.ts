import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { PluginHost } from "../../../packages/core/src/index.ts";
import { openFolder } from "../../../packages/server/src/repo-group.ts";

const fromProject = (relative: string) => fileURLToPath(new URL(`../../../${relative}`, import.meta.url));
const { values, positionals: [id, command] } = parseArgs({ allowPositionals: true, options: { repo: { type: "string", default: fromProject(".") } } });
if (!id) throw new Error("uso: node .claude/skills/criar-plugin/conferir.ts <id> [comando] [--repo pasta]");
const git = await openFolder(values.repo);
if (!git) throw new Error(`"${values.repo}" não tem git`);

const claude = { ask: async ({ prompt }: { prompt: string }) => `(resposta simulada a ${prompt.length} caracteres)` };
const host = new PluginHost({ services: { git, claude } });
const isMine = (item: { id: string }) => item.id.startsWith(`${id}.`);
await host.loadAll(fromProject("plugins"));
if (command) await host.execute(`${id}.${command}`).catch(() => {});

const problems: string[] = [];
const plugin = host.plugins.find((item) => item.id === id);
const panels = host.panels.filter(isMine);
if (!plugin) problems.push(`não há plugins/${id}/plugin.json`);
else if (plugin.error) problems.push(plugin.error);
else if (panels.length === 0) problems.push("nenhuma aba foi registrada");
for (const { id: panel, view } of panels) if (!view) problems.push(`a aba "${panel}" ficou sem conteúdo`);
const first = host.panels.map((panel) => panel.id).sort((a, b) => a.localeCompare(b))[0];
if (id !== "diff" && first?.startsWith(`${id}.`)) problems.push('o id vem antes de "diff" em ordem alfabética e tomaria a primeira aba');

for (const { id: panel, title, view } of panels) console.log(`\nAba "${title}" (${panel}):\n${JSON.stringify(view, null, 2)?.slice(0, 1500)}`);
console.log(`\nComandos: ${host.commands.filter(isMine).map((item) => `${item.id} ("${item.title}")`).join(", ") || "nenhum"}`);
console.log(problems.length > 0 ? `\nProblemas:\n- ${problems.join("\n- ")}` : "\nTudo certo.");
await host.stop();
process.exit(problems.length > 0 ? 1 : 0);
