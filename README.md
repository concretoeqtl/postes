# Recebimento de Postes

Aplicação web para consulta de notas fiscais e conferência de recebimento de materiais.

## Aplicação principal

- **Frontend GitHub Pages:** `index.html`.
- **Configuração pública do Firebase e endereço da API:** `assets/js/config.js` (arquivo utilizado pelo frontend).
- **Autenticação:** Firebase Authentication.
- **API operacional:** Cloudflare Worker em `api/src/index.js`.
- **Dados:** Google Sheets e anexos no Google Drive, acessados pelo Worker.
- **Configuração do Worker:** `api/wrangler.jsonc`.

## Hospedagem Firebase

O diretório `public/` é o destino configurado em `firebase.json`. A página `public/index.html` e as regras `firestore.rules` são mantidas para essa publicação. O projeto Firebase é definido em `.firebaserc`.

O script `deploy/publicar.sh` publica o Hosting e as regras do Firestore e, em seguida, executa `deploy/carregar_teste.py` para disponibilizar os registros fictícios definidos em `deploy/nota-teste.json`.

## Validação

O workflow `.github/workflows/validate-api.yml` verifica a sintaxe do Worker, do módulo frontend e a configuração do Wrangler.

## Segurança

As configurações em `assets/js/config.js` são públicas e não devem conter credenciais privadas. Chaves de serviço, segredos OAuth e tokens devem permanecer exclusivamente nas variáveis e secrets do Cloudflare Worker.