const SHEETS_API = "https://sheets.googleapis.com/v4/spreadsheets/";
const FIREBASE_LOOKUP = "https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=";
const encoder = new TextEncoder();
let googleTokenCache = "";
let googleTokenExpiresAt = 0;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function json(data, status, origin, env) {
  const headers = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
  if (origin && origin === env.ALLOWED_ORIGIN) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Vary"] = "Origin";
  }
  return new Response(JSON.stringify(data), { status: status || 200, headers: headers });
}
function digitsOnly(value) { return String(value == null ? "" : value).replace(/\D/g, ""); }
function normalizeKey(value) {
  const key = digitsOnly(value);
  if (!/^\d{44}$/.test(key)) throw new HttpError(400, "Chave inválida. Informe exatamente 44 dígitos.");
  return key;
}
function toNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (value == null || value === "") return 0;
  let text = String(value).trim().replace(/\s/g, "");
  if (text.indexOf(",") >= 0) {
    text = text.replace(/\./g, "").replace(",", ".");
  } else if (/^-?\d{1,3}(?:\.\d{3})+$/.test(text)) {
    text = text.replace(/\./g, "");
  }
  const number = Number(text);
  return Number.isFinite(number) ? number : 0;
}
function normalizeReceived(value) {
  if (value === true) return true;
  if (value === false || value == null || value === "") return false;
  const text = String(value).trim().toLowerCase();
  return text === "sim" || text === "true" || text === "yes";
}
function base64UrlBytes(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function base64UrlText(value) { return base64UrlBytes(encoder.encode(value)); }
function pemToBytes(pem) {
  const encoded = String(pem || "").replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "").replace(/\s/g, "");
  if (!encoded) throw new HttpError(500, "A chave privada da conta técnica não está configurada.");
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
async function getGoogleAccessToken(env) {
  const now = Math.floor(Date.now() / 1000);
  if (googleTokenCache && googleTokenExpiresAt - 60 > now) return googleTokenCache;
  if (!env.GOOGLE_SERVICE_ACCOUNT_JSON) {
    throw new HttpError(503, "A credencial de acesso à planilha ainda não foi configurada.");
  }
  let service;
  try { service = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON); }
  catch (_) { throw new HttpError(500, "A credencial da conta técnica está em formato inválido."); }
  if (!service.client_email || !service.private_key) {
    throw new HttpError(500, "A credencial da conta técnica está incompleta.");
  }
  const tokenUri = service.token_uri || "https://oauth2.googleapis.com/token";
  const issuedAt = now;
  const header = base64UrlText(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64UrlText(JSON.stringify({
    iss: service.client_email,
    scope: "https://www.googleapis.com/auth/spreadsheets",
    aud: tokenUri,
    iat: issuedAt,
    exp: issuedAt + 3500
  }));
  const unsigned = header + "." + claim;
  let signingKey;
  try {
    signingKey = await crypto.subtle.importKey(
      "pkcs8", pemToBytes(service.private_key),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]
    );
  } catch (_) {
    throw new HttpError(500, "Não foi possível carregar a chave privada da conta técnica.");
  }
  const signature = await crypto.subtle.sign(
    { name: "RSASSA-PKCS1-v1_5" }, signingKey, encoder.encode(unsigned)
  );
  const assertion = unsigned + "." + base64UrlBytes(new Uint8Array(signature));
  const response = await fetch(tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: assertion
    })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.access_token) {
    throw new HttpError(502, "O Google não aceitou a credencial da conta técnica. Confira a chave e o acesso.");
  }
  googleTokenCache = result.access_token;
  googleTokenExpiresAt = now + Number(result.expires_in || 3600);
  return googleTokenCache;
}
async function googleApi(env, path, options) {
  const accessToken = await getGoogleAccessToken(env);
  const response = await fetch(SHEETS_API + encodeURIComponent(env.GOOGLE_SPREADSHEET_ID) + path, {
    method: options && options.method ? options.method : "GET",
    headers: { "Authorization": "Bearer " + accessToken, "Content-Type": "application/json" },
    body: options && options.body ? JSON.stringify(options.body) : undefined
  });
  const text = await response.text();
  let result = {};
  try { result = text ? JSON.parse(text) : {}; } catch (_) {}
  if (!response.ok) {
    if (response.status === 404) throw new HttpError(500, "A planilha ou uma das abas configuradas não foi encontrada.");
    if (response.status === 403) throw new HttpError(403, "A conta técnica não tem permissão. Compartilhe a planilha com o e-mail da conta de serviço.");
    if (response.status === 429) throw new HttpError(429, "Limite temporário da API Google Sheets atingido. Aguarde e tente novamente.");
    throw new HttpError(502, "Falha ao comunicar com a API Google Sheets.");
  }
  return result;
}
async function readValues(env, range) {
  const result = await googleApi(env, "/values/" + encodeURIComponent(range) + "?valueRenderOption=FORMATTED_VALUE");
  return Array.isArray(result.values) ? result.values : [];
}
async function getSheetMetadata(env) {
  const fields = encodeURIComponent("sheets.properties(sheetId,title,hidden)");
  const result = await googleApi(env, "?fields=" + fields);
  return (result.sheets || []).map(function(sheet) { return sheet.properties || {}; });
}
async function ensureAuditSheet(env, sheets) {
  let audit = sheets.find(function(sheet) { return sheet.title === "AUDITORIA"; });
  if (audit) return audit;
  const result = await googleApi(env, ":batchUpdate", {
    method: "POST",
    body: { requests: [{ addSheet: { properties: {
      title: "AUDITORIA", hidden: true,
      gridProperties: { rowCount: 1000, columnCount: 10 }
    } } }] }
  });
  const created = result.replies && result.replies[0] && result.replies[0].addSheet;
  if (created && created.properties) return created.properties;
  const refreshed = await getSheetMetadata(env);
  audit = refreshed.find(function(sheet) { return sheet.title === "AUDITORIA"; });
  if (!audit) throw new HttpError(502, "Não foi possível preparar a aba de auditoria.");
  return audit;
}
function asCell(value) {
  if (typeof value === "number" && Number.isFinite(value)) return { userEnteredValue: { numberValue: value } };
  return { userEnteredValue: { stringValue: String(value == null ? "" : value) } };
}
function makeAuditTimestamp() {
  return new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", hour12: false });
}
async function searchInvoice(env, key) {
  const values = await readValues(env, "'NOTAS_ITENS'!A2:M");
  const result = [];
  values.forEach(function(row) {
    const shown = Array.isArray(row) ? row : [];
    if (digitsOnly(shown[12]) !== key) return;
    result.push({
      id: String(shown[0] == null ? "" : shown[0]).trim(),
      ID: String(shown[0] == null ? "" : shown[0]).trim(),
      FORNECEDOR: String(shown[1] || ""),
      CNPJ: String(shown[2] || ""),
      NF: String(shown[3] || ""),
      EMISSAO: String(shown[4] || ""),
      MATERIAL: String(shown[5] || ""),
      DESCRICAO: String(shown[6] || ""),
      "QTD NF": toNumber(shown[7]),
      CENTRO: String(shown[8] || ""),
      DEPOSITO: String(shown[9] || ""),
      RECEBIDO: normalizeReceived(shown[10]),
      "QTD RECEBIDA": toNumber(shown[11])
    });
  });
  return result;
}
async function updateInvoice(env, key, requested, user) {
  if (!Array.isArray(requested) || requested.length === 0) throw new HttpError(400, "Nenhum item informado para atualização.");
  if (requested.length > 200) throw new HttpError(400, "O limite por operação é de 200 itens.");

  const values = await readValues(env, "'NOTAS_ITENS'!A2:M");
  const sheets = await getSheetMetadata(env);
  const dataSheet = sheets.find(function(sheet) { return sheet.title === "NOTAS_ITENS"; });
  if (!dataSheet) throw new HttpError(500, "Aba NOTAS_ITENS não encontrada.");
  const auditSheet = await ensureAuditSheet(env, sheets);
  const auditValues = await readValues(env, "'AUDITORIA'!A:J");
  const updates = [];
  const seenIds = new Set();
  const seenRows = new Set();

  requested.forEach(function(item) {
    const itemId = String(item && item.id != null ? item.id : "").trim();
    if (!itemId) throw new HttpError(400, "Item sem identificador.");
    if (seenIds.has(itemId)) throw new HttpError(400, "O mesmo item foi enviado mais de uma vez.");
    seenIds.add(itemId);

    const received = item.recebido === true || String(item.recebido).toLowerCase() === "sim";
    const quantity = Number(item.qtdRecebida);
    if (!Number.isSafeInteger(quantity) || quantity < 0) throw new HttpError(400, "QTD RECEBIDA deve ser um número inteiro não negativo.");
    if (received && quantity < 1) throw new HttpError(400, "Informe a quantidade do item recebido.");
    if (!received && quantity !== 0) throw new HttpError(400, "Para marcar Não recebido, a quantidade deve ser zero.");

    const matches = [];
    values.forEach(function(row, index) {
      const shown = Array.isArray(row) ? row : [];
      const rowId = String(shown[0] == null ? "" : shown[0]).trim();
      if (rowId === itemId && digitsOnly(shown[12]) === key) matches.push({ rowNumber: index + 2, row: shown });
    });
    if (matches.length !== 1) {
      throw new HttpError(409, matches.length > 1 ? "ID de item duplicado para esta nota." : "Item não encontrado para esta chave.");
    }

    const found = matches[0];
    if (Object.prototype.hasOwnProperty.call(item, "expectedRecebido") &&
        Object.prototype.hasOwnProperty.call(item, "expectedQtdRecebida")) {
      const expectedReceived = item.expectedRecebido === true;
      const expectedQuantity = Number(item.expectedQtdRecebida);
      if (normalizeReceived(found.row[10]) !== expectedReceived ||
          toNumber(found.row[11]) !== expectedQuantity) {
        throw new HttpError(409, "conflict");
      }
    }
    if (seenRows.has(found.rowNumber)) throw new HttpError(400, "A solicitação contém uma linha repetida.");
    seenRows.add(found.rowNumber);
    const invoiceQuantity = toNumber(found.row[7]);
    if (quantity > invoiceQuantity) throw new HttpError(400, "Quantidade recebida não pode superar QTD NF.");

    updates.push({
      rowNumber: found.rowNumber,
      id: itemId,
      material: String(found.row[5] || ""),
      previousReceived: normalizeReceived(found.row[10]),
      previousQuantity: toNumber(found.row[11]),
      received: received,
      quantity: quantity
    });
  });

  const requests = [];
  if (auditSheet.hidden !== true) {
    requests.push({ updateSheetProperties: {
      properties: { sheetId: auditSheet.sheetId, hidden: true }, fields: "hidden"
    } });
  }

  updates.forEach(function(item) {
    requests.push({ updateCells: {
      range: {
        sheetId: dataSheet.sheetId,
        startRowIndex: item.rowNumber - 1,
        endRowIndex: item.rowNumber,
        startColumnIndex: 10,
        endColumnIndex: 12
      },
      rows: [{ values: [asCell(item.received ? "Sim" : "Não"), asCell(item.quantity)] }],
      fields: "userEnteredValue"
    } });
  });

  const header = [
    "DATA/HORA", "USUÁRIO", "CHAVE", "LINHA", "ID", "MATERIAL",
    "RECEBIDO ANTERIOR", "RECEBIDO NOVO", "QTD ANTERIOR", "QTD NOVA"
  ];
  let auditStartIndex = auditValues.length;
  if (auditValues.length === 0) {
    requests.push({ updateCells: {
      range: { sheetId: auditSheet.sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 10 },
      rows: [{ values: header.map(asCell) }],
      fields: "userEnteredValue"
    } });
    auditStartIndex = 1;
  }

  const auditRows = updates.map(function(item) {
    return [
      makeAuditTimestamp(), user.email, key, item.rowNumber, item.id, item.material,
      item.previousReceived ? "Sim" : "Não", item.received ? "Sim" : "Não",
      item.previousQuantity, item.quantity
    ];
  });
  requests.push({ updateCells: {
    range: {
      sheetId: auditSheet.sheetId,
      startRowIndex: auditStartIndex,
      endRowIndex: auditStartIndex + auditRows.length,
      startColumnIndex: 0,
      endColumnIndex: 10
    },
    rows: auditRows.map(function(row) { return { values: row.map(asCell) }; }),
    fields: "userEnteredValue"
  } });

  await googleApi(env, ":batchUpdate", {
    method: "POST",
    body: { requests: requests, includeSpreadsheetInResponse: false }
  });

  return updates.map(function(item) {
    return { id: item.id, recebido: item.received, qtdRecebida: item.quantity };
  });
}
async function executeAction(env, body) {
  const key = normalizeKey(body.chave);
  if (body.action === "buscar") return await searchInvoice(env, key);
  if (body.action === "atualizar") return await updateInvoice(env, key, body.itens, body.user);
  throw new HttpError(400, "Operação não permitida.");
}
async function authenticateFirebase(env, idToken) {
  if (!idToken) throw new HttpError(401, "Sessão não autenticada.");
  if (!env.FIREBASE_API_KEY) throw new HttpError(503, "Configuração Firebase ausente.");
  const response = await fetch(FIREBASE_LOOKUP + encodeURIComponent(env.FIREBASE_API_KEY), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ idToken: idToken })
  });
  if (!response.ok) throw new HttpError(401, "Sessão inválida ou expirada. Entre novamente no aplicativo.");
  const result = await response.json().catch(() => ({}));
  const account = result.users && result.users[0];
  if (!account || !account.email || account.emailVerified !== true || account.disabled === true) {
    throw new HttpError(403, "Confirme seu endereço de e-mail antes de acessar o aplicativo.");
  }
  return { uid: String(account.localId || ""), email: String(account.email).trim().toLowerCase() };
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    if (origin && origin !== env.ALLOWED_ORIGIN) return json({ ok: false, error: "Origem não autorizada." }, 403, "", env);

    if (request.method === "OPTIONS") {
      if (origin !== env.ALLOWED_ORIGIN) return new Response(null, { status: 403 });
      return new Response(null, { status: 204, headers: {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Max-Age": "86400",
        "Vary": "Origin"
      } });
    }
    if (request.method === "GET") {
      return json({ ok: true, service: "API Recebimento de Postes", version: 2, status: "online" }, 200, origin, env);
    }
    if (request.method !== "POST") return json({ ok: false, error: "Método não permitido." }, 405, origin, env);

    try {
      const raw = await request.text();
      if (raw.length > 64000) throw new HttpError(413, "Solicitação excede o tamanho permitido.");
      let body;
      try { body = JSON.parse(raw || "{}"); }
      catch (_) { throw new HttpError(400, "Corpo da solicitação inválido."); }

      const user = await authenticateFirebase(env, body.token);
      const id = env.SHEET_GATE.idFromName("recebimento-postes-planilha");
      const gate = env.SHEET_GATE.get(id);
      const internal = await gate.fetch("https://sheet-gate.internal/execute", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: body.action, chave: body.chave, itens: body.itens, user: user })
      });
      const result = await internal.json().catch(() => ({ ok: false, error: "Resposta inválida do serviço de planilha." }));
      return json(result, internal.status, origin, env);
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500;
      const message = error instanceof HttpError ? error.message : "Falha interna da API. Tente novamente.";
      return json({ ok: false, error: message }, status, origin, env);
    }
  }
};

export class SheetGate {
  constructor(state, env) { this.state = state; this.env = env; }

  async fetch(request) {
    return this.state.blockConcurrencyWhile(async () => {
      try {
        const body = await request.json();
        const uid = body.user && body.user.uid;
        if (!uid) throw new HttpError(401, "Usuário não autenticado.");
        const key = "rate:" + uid;
        const now = Math.floor(Date.now() / 1000);
        const stored = await this.state.storage.get(key);
        const current = !stored || now - stored.startedAt >= 60
          ? { startedAt: now, count: 0 }
          : stored;
        if (current.count >= 60) throw new HttpError(429, "Limite de 60 operações por minuto atingido. Aguarde um instante.");
        current.count += 1;
        await this.state.storage.put(key, current);

        // A cota do Google conta todas as chamadas da conta de serviço como um único usuário.
        // Reserva-se margem abaixo do limite oficial de 60 chamadas por minuto.
        const globalKey = "rate:google-sheets";
        const globalStored = await this.state.storage.get(globalKey);
        const globalRate = !globalStored || now - globalStored.startedAt >= 60
          ? { startedAt: now, count: 0 }
          : globalStored;
        const weight = body.action === "atualizar" ? 5 : 1;
        if (globalRate.count + weight > 50) {
          throw new HttpError(429, "Limite compartilhado de consultas à planilha atingido. Aguarde até 1 minuto.");
        }
        globalRate.count += weight;
        await this.state.storage.put(globalKey, globalRate);

        const data = await executeAction(this.env, body);
        return new Response(JSON.stringify({ ok: true, data: data }), {
          status: 200, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
        });
      } catch (error) {
        const status = error instanceof HttpError ? error.status : 500;
        const message = error instanceof HttpError ? error.message : "Falha ao processar a operação na planilha.";
        return new Response(JSON.stringify({ ok: false, error: message }), {
          status: status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
        });
      }
    });
  }
}
