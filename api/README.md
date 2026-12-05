# API Recebimento de Postes — Cloudflare Workers

Backend gratuito do aplicativo Recebimento de Postes. A planilha permanece privada e os operadores são autenticados pelo Firebase.

## Publicação

- Cloudflare Workers no plano Free.
- Repositório: concretoeqtl/postes.
- Diretório raiz do Worker: api.
- Nome do Worker: recebimento-postes-api.
- Comando de build: deixar vazio.
- Comando de deploy: npx wrangler deploy.

## Credencial Google (não colocar no GitHub)

1. No Google Cloud Console, abra o projeto recebimento-de-postes.
2. Habilite a Google Sheets API.
3. Crie uma conta de serviço e gere uma chave JSON.
4. Compartilhe somente a planilha Base de Notas — Recebimento de Postes com o e-mail da conta de serviço, como Editor.
5. No Cloudflare, abra o Worker > Settings > Variables and Secrets > Add > Secret.
6. Nome: GOOGLE_SERVICE_ACCOUNT_JSON.
7. Valor: cole o conteúdo JSON completo da chave. Não salve essa chave no repositório nem a envie em mensagens.

## API e proteção

- GET /: verificação de saúde, sem expor dados.
- POST /: operações autenticadas buscar e atualizar.
- Exige usuário Firebase ativo com e-mail confirmado.
- A API só altera NOTAS_ITENS!K:L e registra o histórico em AUDITORIA.
- O Worker inclui bloqueio de concorrência por Durable Object, limite por usuário e reserva de cota para a conta técnica.
- Gravação e auditoria são feitas na mesma operação atômica da Google Sheets API.
- Um Durable Object serializa chamadas, limita cada usuário a 60 operações por minuto e reserva no máximo 50 chamadas ponderadas por minuto para a conta de serviço compartilhada, mantendo margem abaixo da cota oficial do Google.
- A chave privada da conta de serviço nunca deve ficar no GitHub, HTML ou JavaScript do navegador.

## Anexos de notas fiscais

- Pasta de destino no Drive: `RECEBIMENTO_POSTES/ANEXOS`.
- ID da pasta: `1MAA7sI1uORDQVeawcr3wYZtNJjBfmNwb`.
- Nome do PDF: `NUMERO_NOTA_FISCAL_FORNECEDOR.pdf`.
- Um único PDF por chave de nota fiscal.
- A coluna N (ANEXOS) receberá o link do arquivo.
- Os arquivos permanecerão privados; o acesso dos operadores será mediado pela aplicação autenticada.

A conta de serviço usada para Sheets não pode ser proprietária de arquivos no Meu Drive. O upload no Meu Drive será feito em nome do proprietário por OAuth 2.0, com o escopo mínimo `drive.file`. A pasta será concedida ao app por meio do Google Picker, sem permissão geral ao Drive.
