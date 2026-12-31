---
name: criar-plugin
description: Passo a passo para criar, alterar ou corrigir um plugin do claude-diff-studio, que adiciona uma aba no topo do app (como Diff, Sessões e Histórico). Use sempre que o usuário pedir um plugin, uma aba nova ou uma funcionalidade que possa ser um plugin.
---

# Criar um plugin

Um plugin é uma pasta em `plugins/` que cria abas no topo do app, com botões próprios. Ele só importa `@studio/plugin-api`.

## 1. Confira se a API basta

| O plugin pode | Como |
|---|---|
| Criar abas e trocar o conteúdo delas | `ctx.panels.register`, `ctx.panels.update` |
| Mostrar texto em markdown, tabela ou diff | `PanelView`: `text`, `table`, `diff` |
| Criar botões, que aparecem só nas abas dele e não enviam argumentos | `ctx.commands.register` |
| Chamar comandos de outro plugin | `ctx.commands.execute("diff.staged")` |
| Saber que o repositório mudou | `ctx.events.on("repo:changed", ...)` |
| Ler o diff e os arquivos alterados | `ctx.git.diff`, `ctx.git.file`, com a permissão `git:read` |
| Fazer uma pergunta isolada ao Claude | `ctx.claude.ask`, com a permissão `claude:ask` |

O plugin **não pode**:

- mexer nas abas que já existem (Diff, Sessões, Histórico) nem nas de outro plugin;
- usar HTML, CSS, React, formulários ou links que executem ações;
- ler arquivos sem mudanças, commits, sessões ou a conversa do chat;
- saber a pasta aberta ao iniciar: ela só vem em `repo:changed`.

Se o pedido precisar de algo desta lista, **pare e avise o usuário** antes de escrever código: diga o que falta e proponha
ampliar a API (skill `arquitetura`, "Onde colocar uma mudança") ou uma versão que caiba no que existe.
Não contorne com `fs`, `child_process` ou import de outros pacotes para acessar o repositório ou o Claude.

## 2. Crie os arquivos

Três arquivos em `plugins/<id>/`:

`plugin.json`: todos os campos são obrigatórios e nenhum outro é aceito.

```json
{
  "id": "resumo",
  "name": "Resumo",
  "version": "0.1.0",
  "apiVersion": 1,
  "runtime": "node",
  "main": "server.ts",
  "permissions": ["git:read"]
}
```

- `id`: igual ao nome da pasta, só com letras minúsculas, números e hífen. **Precisa vir depois de `diff` em ordem alfabética**:
  as abas seguem essa ordem, e um id anterior tomaria o lugar do Diff como primeira aba e pararia a atualização do Histórico.
- `apiVersion`: o valor de `API_VERSION` em `packages/plugin-api/src/manifest.ts`.
- `permissions`: só as usadas; `[]` se nenhuma.

`package.json`:

```json
{
  "name": "@studio-plugin/resumo",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "dependencies": { "@studio/plugin-api": "*" }
}
```

`server.ts`:

```ts
import { definePlugin } from "@studio/plugin-api";

export default definePlugin({
  async activate(ctx) {
    async function atualizar() {
      const { files } = await ctx.git.diff({ target: "working" });
      await ctx.panels.update("arquivos", {
        type: "table",
        columns: ["Arquivo", "Adicionadas", "Removidas"],
        rows: files.map(({ path, additions, deletions }) => [path, additions, deletions]),
      });
    }

    await ctx.panels.register({ id: "arquivos", title: "Resumo" });
    await ctx.commands.register({ id: "atualizar", title: "Atualizar" }, atualizar);
    await ctx.events.on("repo:changed", atualizar);
    await atualizar();
  },
});
```

`plugins/diff` é o exemplo real, com botões que mudam o que a aba mostra.

## 3. Regras do código

- **Ordem:** registre a aba antes do primeiro `update` e termine o `activate` com o conteúdo já na tela.
- **Tempo:** `activate` tem 10 s. Tarefa demorada fica em um comando, nunca no `activate`.
- **Estado:** guarde dentro do `activate`, não no topo do arquivo. Ao trocar de repositório, o mesmo módulo é ativado de novo
  e o estado do anterior vazaria.
- **Ids:** os de abas e comandos são locais (`arquivos`, não `resumo.arquivos`), com letras sem acento, números e hífen.
- **Dados:** só JSON. Datas viram texto; nada de funções, classes ou `Date`.
- **`update` troca tudo:** envie sempre o conteúdo completo.
- **Estados da tela:** mostre um texto quando não houver nada, e "Carregando…" antes de uma tarefa demorada.
- **Erros:** deixe a exceção subir, com mensagem que diga o que houve; o app a mostra em um aviso. Não use `catch` vazio.
- **`deactivate`:** só para recursos próprios, como timers. Abas, comandos e eventos o app remove.
- **Claude:** `ask` consome o limite do plano ou da API. Chame só quando o usuário clicar em um botão, nunca no `activate` nem
  em `repo:changed`. Ele não vê os arquivos: inclua no `prompt` o que precisar, com limite de tamanho.
- **Vários projetos:** em uma pasta com vários repositórios, os caminhos começam com a pasta do projeto. Não suponha um só.
- **Arquivo sem texto:** `additions` e `deletions` são `null` em binários; em `git.file`, `original` e `modified` também podem ser.
- **Sistemas:** precisa funcionar no Windows e no Linux.
- **Dependências:** prefira o que o Node já tem. Se precisar de um pacote, combine com o usuário antes.
- Textos da interface em português e TypeScript conforme a skill `arquitetura`: sem `any` e só sintaxe apagável.

## 4. Confira

1. `npm install`, para registrar a pasta nova no `package-lock.json`.
2. `node .claude/skills/criar-plugin/conferir.ts <id>`: carrega o plugin com o git deste repositório e um Claude simulado, e
   mostra a situação, as abas e os comandos. Com `<comando>` no fim, executa o comando antes; com `--repo <pasta>`, usa outra pasta.
3. `npm run typecheck`, `npm run lint` e `npm test`.
4. Reinicie o app: o código dos plugins só é lido ao iniciar. Siga "Reiniciar o app é parte da tarefa" no `CLAUDE.md`.
5. Diga ao usuário o nome da aba, o que ela mostra e, se usar o Claude, qual botão consome o limite.

Só crie teste se houver lógica que valha a pena. Ele fica em `packages/core/test/`, seguindo "o plugin diff mostra o diff e se
atualiza" em `host.test.ts`.
