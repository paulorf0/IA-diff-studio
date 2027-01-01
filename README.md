# claude-diff-studio

Mostra no navegador o diff de um repositório git, atualizado ao vivo e extensível por plugins.

Requer Node.js 24 ou mais novo e git.

```sh
npm install
npm run build
npm start -- caminho/do/repositorio
```

Use `--port <n>` para escolher a porta. Com `--no-open`, o Studio aguarda a primeira conexão e libera a porta cinco segundos após a última janela fechar, assim que os pedidos e as tarefas dos agentes terminarem.

Para abrir outra pasta sem reiniciar, clique no nome da atual no canto superior esquerdo. Uma pasta com vários
projetos mostra o diff de cada um separado; em uma pasta sem git, o programa pergunta antes de criar um.

Na aba **Arquivos**, ao lado de **Mudanças**, dá para abrir e comentar qualquer arquivo do projeto, mesmo sem mudanças.
Os ignorados pelo git não aparecem. Nas duas abas, os botões no topo expandem ou recolhem todas as pastas, e o campo de
pesquisa filtra pelo nome.

Para abrir o VS Code em uma linha, passe o mouse sobre ela e clique no ícone à esquerda do número, ou use o botão direito e
**Abrir no VS Code**. No Linux, o comando `code` precisa funcionar no terminal.

Em arquivos JavaScript e TypeScript, **Ctrl+clique** em um nome mostra as referências, a definição, quem chama e o que ele chama, com o
código ao lado. Também dá pelo botão direito, com F12 (definição), Shift+F12 (referências) ou Shift+Alt+H (quem chama). Dentro da tela,
o Ctrl+clique continua a partir do código mostrado e **Voltar** retorna.

O botão **Comitar** pede o commit ao assistente selecionado ou cria um com o título e a mensagem que você escrever. Em uma pasta com vários
projetos, cada um com mudanças tem o seu.

Na lista de mudanças, Ctrl+clique e Shift+clique selecionam vários arquivos, para comitar ou recusar só eles. Para recusar só um
trecho, passe o mouse sobre ele no diff. Toda recusa pode ser desfeita pelo aviso que aparece, enquanto o arquivo não mudar de novo.

**Marcar como revisado** ajuda a acompanhar um diff grande: a marca sai sozinha se o arquivo mudar. Para trocar ou criar uma
branch, clique no nome da atual, no topo.

## Histórico

A aba **Histórico** mostra os commits da pasta aberta em uma linha do tempo, com as branches e os merges. Em uma pasta com
vários projetos, pesquise e escolha na lateral qual ver. Clique em um commit para ver os detalhes e em um arquivo para ver o diff.

Dá para pesquisar na mensagem, no autor e no hash, ou por um trecho de código adicionado ou removido, e filtrar por período,
branch ou tag, autor, tipo (`feat`, `fix`…), pasta ou arquivo e merges. Clicar em uma barra do gráfico filtra por ela.

No topo, **Fetch**, **Pull** e **Push** sincronizam a branch atual com o remoto, e **Publicar branch** a envia pela primeira vez.
O push pergunta se deve enviar todos os commits ou só até um deles; os anteriores ao escolhido vão junto.
Se houver commits dos dois lados, o pull pergunta se deve usar merge ou rebase; se der conflito, ele é desfeito. O push nunca é
forçado. O login é o que o git já usa no terminal.

**Link de merge** monta o link que abre a criação do merge (pull request ou merge request) com as branches já preenchidas, para
copiar e terminar no navegador. Depois de um push, aparece também o link que o próprio remoto responder.
Funciona com GitHub, GitLab, Bitbucket Cloud, Azure DevOps, Gitea e Forgejo.

Embaixo, pergunte ao assistente sobre o commit escolhido ou sobre os commits filtrados. A resposta sai na conversa ao lado.

## Sessões

A aba **Sessões** mostra as conversas com as IAs deste computador, inclusive as abertas no terminal: dá para
continuar, buscar, renomear, etiquetar, duplicar, arquivar e remover. Várias podem trabalhar ao mesmo tempo.
Para trocar de sessão sem sair do diff, clique no nome dela no topo do chat.

No chat, o ícone de ramificação cria um fork: uma cópia da conversa, inteira ou até antes de uma mensagem. A seta de cada
mensagem volta para antes dela, restaurando a conversa, o código ou os dois, como o `/rewind` do Claude Code. O código só
volta no Claude, e no que ele alterou com as ferramentas de edição, não no que foi mudado por comandos do terminal.

## Plugins

Os plugins ficam em `plugins/`; use `plugins/diff` como modelo.

## IAs

No topo, em **Assistente**, escolha entre Claude e Codex. O chat é o mesmo para as duas: conversa, ações, aprovações, sessões,
contexto, uso, skills e MCP. O que uma delas não oferecer aparece desligado ou com um aviso.

Abaixo da mensagem ficam as opções, que valem a partir da próxima. As perguntas feitas por plugins usam sempre o Claude, com as opções dele.

- **Acesso:** a **assinatura**, o padrão, usa o seu login e consome o limite do plano. A **API** é cobrada por uso e pede uma
  variável de ambiente definida antes de iniciar o programa.
- **Modelo** e **esforço**, com o que cada IA oferecer.
- **Modo de aprovação**, por sessão: **Pedir aprovação**, o padrão, pergunta antes de rodar comandos e alterar arquivos;
  **Automático** só pergunta quando for necessário. No Claude, muda na hora; no Codex, na próxima mensagem.

| | Login da assinatura | Chave da API |
|---|---|---|
| Claude | `claude auth login` | `ANTHROPIC_API_KEY` |
| Codex | `codex login` | `OPENAI_API_KEY` |

O Codex precisa do Codex CLI instalado. Se ele não for encontrado, indique o executável em `CODEX_BIN`. Ele não guarda os
arquivos de cada mensagem, então voltar restaura só a conversa, e também não tem etiquetas nas sessões.

O uso do Claude com assinatura é só pessoal: a Anthropic não permite que produtos de terceiros ofereçam esse login. Para
distribuir o programa, use a API.

As IAs carregam as próprias configurações, incluindo permissões já liberadas e hooks do repositório aberto. Por isso, use o chat
só em repositórios em que você confia.

Para acrescentar outra IA, implemente `Agent` (`packages/server/src/agents/agent.ts`) e inclua em `all.ts`. A tela não muda.
