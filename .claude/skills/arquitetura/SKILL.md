---
name: arquitetura
description: Regras de arquitetura e TypeScript do claude-diff-studio. Use ao criar ou alterar plugins, serviços, painéis, runtimes ou a API de plugins, ao decidir em que pacote um código deve ficar e ao avaliar um padrão de projeto.
---

# Arquitetura do claude-diff-studio

## Quem pode importar quem

- `plugin-api`: nenhum pacote. É o contrato público.
- `core`: só `plugin-api`. Não conhece git, HTTP nem IAs; recebe serviços prontos.
- `server`: `core` e `plugin-api`. Implementa os serviços e liga tudo.
- `web`: só tipos dos outros pacotes. Fala com o servidor por WebSocket.
- `plugins/*`: só `plugin-api`.

O lint cobra essas regras. Se um plugin precisar de algo que a API não oferece, amplie a API; não abra exceção.

## Onde colocar uma mudança

- **Feature nova:** comece por um plugin.
- **Plugin:** siga a skill `criar-plugin`.
- **Serviço (algo que plugins podem pedir):**
  1. Interface em `plugin-api`, incluída no `PluginContext`
  2. Mensagem e permissão em `core/src/messages.ts`
  3. Repasse em `core/src/context.ts` e `core/src/host.ts`
  4. Implementação em `server`
- **IA nova:** implementação de `Agent` em `server/src/agents/`, incluída em `all.ts`. `chat.ts`, `sessions.ts` e `web` não
  conhecem nenhuma IA pelo nome; o que variar vira campo do contrato.
- **Tipo de painel:** tipo em `plugin-api/src/panels.ts`, validação em `messages.ts` e desenho em `web`.
- **Linguagem de plugin:** nova implementação de `Runtime` em `core/src/runtime.ts`.

## Contrato dos plugins

- Só JSON e chamadas assíncronas. Nada de funções, classes ou `Date` nos dados.
- Mudança que quebra plugins existentes aumenta `API_VERSION`.

## TypeScript

- Sem `any`. Para dado desconhecido, `unknown` e validação.
- Valide com Zod o que vem de fora: plugins, navegador e arquivos.
- Variações de um dado são uniões com campo `type`, não campos opcionais combinados.
- Só sintaxe apagável: sem `enum` nem propriedades no construtor. O Node executa o `.ts` direto.
- Mensagens de erro dizem o que aconteceu e, se possível, como corrigir.

## Padrões de projeto

- Passe dependências por parâmetro, para poder simular git e IAs nos testes.
- Crie uma interface quando houver duas implementações reais, ou uma real e uma de teste.
- Prefira função a classe; use classe quando houver estado com ciclo de vida.
- Só extraia uma abstração na terceira repetição.
- Divida um arquivo quando ele tiver dois motivos para mudar, não por tamanho.

## Testes

- Teste comportamento pela interface pública do pacote.
- Git é testado com repositórios temporários reais; as IAs, com versões simuladas.
- Antes de concluir: `npm run typecheck`, `npm run lint` e `npm test`.
