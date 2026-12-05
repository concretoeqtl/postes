# Recebimento de Postes

Aplicação web para consulta de notas fiscais e conferência de recebimento de materiais.

## Arquitetura

- **Frontend:** HTML, CSS e JavaScript modular.
- **Autenticação:** Firebase Authentication.
- **Dados operacionais:** Google Sheets, acessado por Google Apps Script.
- **Hospedagem prevista:** GitHub Pages.

## Estrutura

```
index.html
assets/
  css/style.css
  js/
    config.js
    auth.js
    api.js
    app.js
apps-script/
  Code.gs
```

## Configuração pendente

1. Preencher os dados do projeto Firebase em `assets/js/config.js`.
2. Vincular o Apps Script à planilha **Base de Notas — Recebimento de Postes**.
3. Confirmar o cabeçalho exato da coluna da chave NF-e. O código inicial procura `CHAVE`.
4. Publicar o Apps Script como aplicação web e informar a URL em `APPS_SCRIPT_URL`.
5. Revisar as regras de autorização antes de liberar o uso.

## Segurança

O Firebase autentica o usuário, mas a autorização de acesso à planilha também deverá ser validada no backend. Não inserir credenciais privadas ou tokens no frontend.

## Status

Estrutura inicial do projeto. A integração ainda depende da configuração do Firebase, do cabeçalho real da planilha e da publicação do Apps Script.
