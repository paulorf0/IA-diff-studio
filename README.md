# claude-diff-studio

Mostra no navegador o diff de um repositório git, atualizado ao vivo e extensível por plugins.

Requer Node.js 24 ou mais novo e git.

```sh
npm install
npm run build
npm start -- caminho/do/repositorio
```

Opções: `--port <n>` e `--no-open`.

Os plugins ficam em `plugins/`; use `plugins/resumo` como modelo.
