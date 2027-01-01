# Instruções do Codex para claude-diff-studio

App local que mostra no navegador o diff ao vivo de repositórios Git, com chat de IAs (Claude, Codex) e plugins.
O projeto usa workspaces npm, TypeScript em ESM e Node.js 24 ou superior. O Node executa os arquivos `.ts` diretamente.
Só a interface web precisa de build. As referências a Claude, Claude Code e Agent SDK descrevem a integração do aplicativo.

## Como trabalhar neste repositório

- Responda em português, de forma breve e focada. Comente apenas trechos difíceis de entender. Acima de uma função, comente só se o nome for insuficiente.
- Quando solicitado, faça o commit em uma linha com o tipo (`feat:`, `fix:`, `refactor:`, `docs:`, `test:`, `chore:` etc.) e apenas a mudança. Omita corpo, coautoria e assinaturas de IA.
- Se confirmar que o último commit ainda não foi publicado, use `git commit --amend` e atualize a mensagem. Inclua testes no commit apenas a pedido ou se forem essenciais e estáveis.
- Antes de criar ou alterar plugins, serviços, painéis, runtimes ou APIs, ou de decidir onde colocar código, leia [Arquitetura](.claude/skills/arquitetura/SKILL.md).
- Para criar, alterar ou corrigir um plugin ou adicionar uma aba, leia também [Criar um plugin](.claude/skills/criar-plugin/SKILL.md).
  Leia esses guias diretamente no repositório. Use o verificador compartilhado `node .claude/skills/criar-plugin/conferir.ts <id>`.
  Para reiniciar o app, siga as instruções abaixo.

## Comandos

Execute na raiz do repositório. No Windows, se faltar o Node no PATH, adicione `C:\Program Files\nodejs` à sessão. Se o PowerShell bloquear `npm.ps1`, use `npm.cmd`.

- Antes de concluir, rode `npm run typecheck`, `npm run lint` e `npm test`. Informe eventuais falhas.
- Para um arquivo de teste, use `node --test packages/server/test/git.test.ts`. Para filtrar, use `node --test --test-name-pattern="..." packages/server/test/git.test.ts`.
- Após mudar `packages/web`, rode `npm run build`. O servidor entrega `packages/web/dist`. Se só a interface mudou, recarregue a página após o build.
- Para iniciar, use `npm start -- <repo> [--port n] [--no-open]`. O servidor não recarrega o código automaticamente.

## Abrir e reiniciar o app

- Quando o usuário pedir para abrir o projeto neste computador, abra `C:/Users/pricf/Projetos` na porta 4000, sem investigar o código antes.
  Use o comando de [abertura do workspace](../AGENTS.md#abrir-o-claude-diff-studio) quando disponível.
  Se o arquivo externo estiver ausente, rode `node packages/server/src/cli.ts C:/Users/pricf/Projetos --port 4000` em segundo plano no PowerShell.
  Gere o build antes se estiver ausente ou desatualizado. Se o servidor escolher outra porta, informe o usuário e preserve o outro processo.
- Reinicie o app em execução após mudanças no servidor, no core ou nos plugins, sem esperar outro pedido.
  Se houver uma sessão de uma IA trabalhando no app, avise antes de interrompê-la.
  Encerre somente o processo Node do `packages/server/src/cli.ts` deste projeto e inicie-o em segundo plano com a mesma pasta e porta.

## Onde está cada coisa

| Assunto | Arquivo |
|---|---|
| Contrato dos plugins (`PluginContext`, eventos) | `packages/plugin-api/src/plugin.ts` |
| Tipos de painel, git e manifesto | `packages/plugin-api/src/{panels,git,manifest}.ts` |
| Ciclo de vida, comandos, painéis e eventos dos plugins | `packages/core/src/host.ts` |
| Mensagens plugin → app: validação e permissões | `packages/core/src/messages.ts` |
| `ctx` entregue ao plugin | `packages/core/src/context.ts` |
| HTTP, WebSocket, ligação dos serviços e troca de repositório | `packages/server/src/app.ts` |
| Navegação pelas pastas do computador | `packages/server/src/folders.ts` |
| Mensagens navegador ↔ servidor, `AppState`, `ChatState` | `packages/server/src/protocol.ts` |
| Contrato de uma IA: eventos da conversa, sessões gravadas e consultas | `packages/server/src/agents/agent.ts`; a lista das IAs em `all.ts` |
| Claude, pelo Agent SDK | `packages/server/src/agents/claude/`: `claude.ts`, `info.ts` (contexto, uso, skills, MCP), `sessions.ts` e `transcript.ts` (disco) |
| Codex, pelo `codex app-server` | `packages/server/src/agents/codex/`: `codex.ts`, `app-server.ts` (processo e JSON-RPC), `items.ts` (ações e diffs), `info.ts` e `sessions.ts` |
| Uma sessão de qualquer IA: fila, aprovações, opções e itens | `packages/server/src/chat.ts` |
| Chat e opções (acesso, modelo, esforço, modo), iguais para toda IA | `packages/web/src/{Chat,AgentOptions}.tsx` |
| Tela de contexto, uso, skills e MCP | `packages/web/src/AgentInfoDialog.tsx` |
| Todas as sessões: lista, troca, busca e arrumação | `packages/server/src/sessions.ts` |
| Trecho da busca nas conversas | `packages/server/src/excerpt.ts` |
| Leitura do diff e dos arquivos do projeto, e recusa de mudanças | `packages/server/src/git.ts` |
| Histórico de commits: leitura, filtros e contagens | `packages/server/src/history.ts` |
| Fetch, pull e push da branch atual | `packages/server/src/remote.ts`; a barra em `packages/web/src/views/HistorySync.tsx` e a escolha dos commits em `PushDialog.tsx` |
| Link que cria o merge no site do repositório | `packages/web/src/mergeLink.ts` e `views/MergeDialog.tsx`; o site, pelo endereço do remoto, em `packages/server/src/hosting.ts` |
| Pasta com vários projetos: junta os repositórios em um diff só | `packages/server/src/repo-group.ts` |
| Detecção de mudanças por consulta periódica | `packages/server/src/watcher.ts` |
| Abrir um arquivo no VS Code, na linha escolhida | `packages/server/src/vscode.ts`; o botão, `offerOpenLine` em `packages/web/src/editor.ts` |
| Definição, referências e chamadas de um nome (só JavaScript e TypeScript) | `packages/server/src/code-navigation.ts`; a tela em `packages/web/src/views/{CodeNavigationDialog,CodePreview}.tsx` e os atalhos em `packages/web/src/codeNavigation.ts` |
| Token, Host e Origin | `packages/server/src/security.ts` |
| Layout e escolha da view por tipo de painel | `packages/web/src/App.tsx` |
| Cliente WebSocket e estado da interface | `packages/web/src/connection.ts` |
| Tela do diff: só junta as partes abaixo | `packages/web/src/views/DiffView.tsx` |
| Abas abertas e modo de cada uma | `packages/web/src/views/Tabs.tsx`; a barra do arquivo em `FileBar.tsx` |
| Conteúdo da aba: carregamento, editor ou aviso | `packages/web/src/views/{FileContent,DiffEditor}.tsx` |
| Painel lateral e lista de mudanças | `packages/web/src/views/{SidePanel,FileList}.tsx`; a seleção de vários em `usePicks.ts` e a recusa em `DiscardDialog.tsx` |
| Recusa de um trecho do diff | `packages/web/src/discardChange.ts`; no servidor, `discardChange` em `git.ts` e `revert-change.ts` |
| Desfazer uma recusa: cópias e conferência | `packages/server/src/discards.ts`; o aviso com o botão em `App.tsx` |
| Marca de arquivo revisado | `packages/web/src/reviews.ts`; no servidor, `signatures` em `git.ts` |
| Trocar e criar branch | `packages/server/src/branches.ts`; a tela em `packages/web/src/BranchDialog.tsx` |
| Ler e gravar entradas do stage | `packages/server/src/git-index.ts` |
| Todos os arquivos: árvore, filtro e editor | `packages/web/src/views/{FileTree,CodeEditor}.tsx`, `packages/web/src/tree.ts` |
| Opções e funções comuns aos dois editores | `packages/web/src/editor.ts` |
| Troca de repositório: painel e lista de recentes | `packages/web/src/{RepoPicker.tsx,recents.ts}` |
| Voltar a conversa ou o código para antes de uma mensagem: diálogo | `packages/web/src/RewindDialog.tsx`; no servidor, `rewind` em `chat.ts` e `sessions.ts` |
| Comitar: diálogo com o pedido à IA ou título e mensagem | `packages/web/src/CommitDialog.tsx`; no servidor, `commit` em `git.ts` e `repo-group.ts` |
| Separação da lista de arquivos por projeto ou pasta | `packages/web/src/groups.ts` |
| Ação da IA na conversa, expansível | `packages/web/src/ToolCard.tsx`; no servidor, `toolDetail` em `chat.ts` |
| Pedido de aprovação | `packages/web/src/ApprovalCard.tsx` |
| Aba Sessões: filtros, lista e seleção | `packages/web/src/views/SessionsView.tsx`; o painel da direita em `SessionDetail.tsx` |
| Aba Histórico: projeto, filtros, gráfico, lista e pergunta à IA | `packages/web/src/views/{HistoryView,HistoryFilters,HistoryChart,CommitList,HistoryAsk}.tsx` |
| Commit escolhido e o diff de um arquivo dele | `packages/web/src/views/{CommitDetail,CommitFile}.tsx` |
| Colunas das branches, barras por período e texto da pergunta | `packages/web/src/history.ts` |
| Lista para escolher uma sessão: trocar ou receber comentários | `packages/web/src/SessionSwitcher.tsx` |
| Grupos, horários e situações das sessões | `packages/web/src/sessions.ts` |
| Cores e layout (só tema escuro) | `packages/web/src/styles.css`; as do editor em `monaco.ts` |
| Alça para redimensionar painéis (limites no CSS de cada um) | `packages/web/src/Resizer.tsx` |
| Comentários do diff: armazenamento e texto enviado à IA | `packages/web/src/comments.ts` |
| Comentários do diff: rascunho, formulário e lista | `packages/web/src/views/{useDraft,CommentBox,CommentList}.tsx` |
| Recursos e linguagens do Monaco | `packages/web/src/monaco.ts` |

## Fluxos

- **Diff ao vivo:** `watcher` → `host.emit("repo:changed")` → plugin chama `ctx.git.diff` e `ctx.panels.update`
  → `host.onChange` → `app.ts` envia o `state` inteiro → React redesenha.
- **Conteúdo de um arquivo:** não vem no `state`; `FileContent` pede `git.file` quando o arquivo ou `revision` muda.
- **Arquivo sem diff:** a aba "Arquivos" pede `files.list` e `files.read`, também a cada `revision`. Os ignorados pelo git ficam
  de fora, e `Repo.read` recusa caminhos que não estejam na lista.
- **Histórico:** `history.list` é pedido a cada `revision`. O git filtra código, caminho, branch e merges; texto, autor, tipo e data são
  filtrados em `history.ts` sobre a última leitura, que fica guardada até mudar um commit ou uma branch. Lê no máximo 50 mil commits.
- **Chat:** `chat.send` entra na fila do `ChatSession` da sessão aberta, que lê os eventos de `Agent.run`; cada mudança reenvia o
  `ChatState` inteiro. O front só exibe: nome, acessos, modelos e textos vêm prontos do servidor.
- **Troca de IA:** `chat.agent` abre a última conversa dela no repositório. A lista de sessões junta todas as IAs.
- **Ações da IA:** o `ChatState` leva só o resumo e a situação de cada uma; o pedido e o resultado vêm por `sessions.tool`, ao expandir.
- **Comandos (`/context`, `/usage`, `/compact`…):** vão como mensagem e a IA responde. São tratados aqui só `/clear`, em
  `Sessions.send`, que abre outra sessão, e `/model` e `/effort`, em `ChatSession.send`, que mudam as opções da conversa.
- **Contexto, uso, skills e MCP:** o servidor monta os textos e a tela só mostra. No Claude, `info.ts` abre um Claude Code sem mensagem, que não consome uso. As skills do Claude Code usam
  `settings.json` de `CLAUDE_CONFIG_DIR` (por padrão, `~/.claude`) para todos os projetos. O MCP vale só para a pasta da sessão.
- **Sessões:** a lista junta o que cada IA grava no computador, relido a cada 10 s, com as sessões usadas aqui, que têm
  um `ChatSession` cada e continuam trabalhando quando outra é aberta. Sessão aberta em outro programa aparece como parada.
- **Abrir sessão:** `sessions.open` carrega a conversa do disco e, se a pasta dela estiver fora da aberta, troca de repositório.
- **Voltar e fork:** cada mensagem do usuário tem o `id` gravado pela IA. No Claude, `sessions.rewind` restaura os arquivos pelo
  `rewindFiles` do SDK e corta a conversa, que só muda no disco na próxima mensagem (`resumeSessionAt`). Voltar à primeira mensagem
  começa outra sessão. `sessions.fork` copia a conversa e abre a cópia, que não consegue voltar o código das mensagens copiadas.
  O Codex volta só a conversa (`thread/revert`) e não exclui uma conversa que tenha fork.
- **Troca de repositório:** `repo.open` encerra o `Workspace` atual em `app.ts`, carrega os plugins no novo e só então envia o
  `state`. As sessões continuam, e cada repositório lembra a última aberta nele; os recentes ficam no `localStorage`.
- **Pasta sem git:** `repo.open` responde `needsGit`; só com `create`, após o usuário confirmar, `GitRepo.create` cria o
  repositório com um primeiro commit. Se a pasta já tiver repositórios dentro, abre todos juntos, sem criar nada.
- **Recusa:** antes de mudar algo, `Discards` copia os arquivos para `.git/studio-recusas` (as 20 últimas) e guarda as entradas do stage.
  Desfazer é negado se um dos arquivos mudou depois. Os ids valem até trocar de repositório ou reiniciar; as cópias ficam no disco.
- **Commit só de alguns arquivos:** é montado em um stage temporário (`GIT_INDEX_FILE`), e o resto do stage verdadeiro não muda.
- **Revisados:** a marca fica no `localStorage` com a assinatura do diff do arquivo, conferida a cada `revision`; se mudar, deixa de valer.
- **Comentários:** ficam no `sessionStorage` da aba até o envio; os escolhidos (um, alguns ou todos) saem em um só `chat.send`.
  Vão para a sessão aberta ou, por "Enviar para…", para outra, que recebe sem ser aberta. O caminho do arquivo segue a pasta dela.
- **Modo de aprovação** — Cada sessão usa `ask` ou `auto` (no Claude, `permissionMode`; no Codex, `approvalPolicy`). As novas herdam o modo da aberta. É a única opção que
  vale no meio de uma resposta, e só nas IAs com `liveMode`. Se o modelo não aceitar `auto`, o serviço volta para `ask`.

## Receitas

- **Novo pedido do navegador:** `requestSchema` e `Results` em `protocol.ts`, `handlers` em `app.ts`,
  chamada com `connection.request(...)`.
- **Nova IA:** pasta em `packages/server/src/agents/` que implementa `Agent`, incluída em `all.ts`. Pode falar com SDK, processo ou
  HTTP, desde que emita os `AgentEvent`. O que ela não oferecer fica de fora de `inspect`, e a tela avisa. O front não muda:
  se precisar de um `if` com o nome da IA nele, falta um campo no contrato.
- **Nova permissão:** tipo em `plugin-api/src/manifest.ts`, schema em `core/src/manifest.ts` e
  `requiredPermission` em `core/src/messages.ts`.
- **Novo evento:** `EventMap` em `plugin-api/src/plugin.ts`, enum de `events.on` em `messages.ts` e `host.emit` no servidor.

## Cuidados

- Ids de comandos e painéis são locais no plugin e viram `<plugin>.<id>` no app; `App.tsx` usa o prefixo para
  mostrar só os comandos do plugin do painel aberto.
- `web` importa só tipos do servidor; por isso `WS_PROTOCOL` é repetido em `connection.ts`.
- `ANTHROPIC_API_KEY` e `OPENAI_API_KEY` só são usadas no acesso `api`; na assinatura saem do ambiente, para não gerar cobrança.
- Cada acesso do Codex tem o seu processo; o da API guarda a chave só na memória, sem mexer no `codex login`.
- Conteúdo de arquivo sai com `\n`, mesmo que o original use CRLF, e tem limite de 2 MiB.
- Os testes não chamam IA real nem leem as conversas do computador: use `agents` em `startApp`, `query`, `listModels`, `files` e `info`
  no Claude, e `connect` no Codex.
- Textos da interface, erros, comentários e nomes de testes em português.
