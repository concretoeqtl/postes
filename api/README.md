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

## Autorização do Google Drive (OAuth pessoal)

O Worker possui os endpoints de configuração:
- `GET /oauth/start`: mostra formulário protegido pela chave temporária de configuração.
- `POST /oauth/start`: valida a chave, cria estado CSRF e redireciona para o consentimento Google.
- `GET /oauth/callback`: valida o estado, troca o código OAuth e armazena o refresh token no Durable Object.

Variáveis e secrets necessários no Worker:
- Variable `GOOGLE_OAUTH_CLIENT_ID`: Client ID do cliente Web OAuth criado no projeto em modo pessoal.
- Secret `GOOGLE_OAUTH_CLIENT_SECRET`: Client Secret do cliente OAuth.
- Secret `GOOGLE_OAUTH_SETUP_KEY`: chave longa e aleatória, usada somente para iniciar a autorização administrativa.
- Variable `GOOGLE_DRIVE_OWNER_EMAIL`: conta proprietária autorizada.

Escopo OAuth solicitado: `openid email https://www.googleapis.com/auth/drive.file`.
O refresh token fica no armazenamento privado do Durable Object, nunca no navegador ou no GitHub.

URI de redirecionamento autorizado:
`https://recebimento-postes-api.concretoequatorial02.workers.dev/oauth/callback`

Origem JavaScript autorizada para a interface e o Google Picker:
`https://concretoeqtl.github.io`

A API Drive também precisa estar habilitada no projeto Google Cloud que contém o cliente OAuth pessoal. O projeto Firebase original e o projeto OAuth pessoal são projetos separados.

A pasta existente no Meu Drive deverá ser selecionada pelo proprietário via Google Picker usando o escopo `drive.file`; somente depois dessa autorização o Worker poderá criar anexos nela.
