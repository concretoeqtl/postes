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
function normalizeHeader(value) {
  return String(value == null ? "" : value).trim().normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").toUpperCase();
}
function buildHeaderMap(headerRow) {
  const headers = Object.create(null);
  (headerRow || []).forEach(function(value, index) {
    const name = normalizeHeader(value);
    if (!name) return;
    if (Object.prototype.hasOwnProperty.call(headers, name)) {
      throw new HttpError(500, "Cabeçalho duplicado na aba NOTAS_ITENS: " + name + ".");
    }
    headers[name] = index;
  });
  return headers;
}
function columnIndex(headers, name, required) {
  const key = normalizeHeader(name);
  const index = Object.prototype.hasOwnProperty.call(headers, key) ? headers[key] : -1;
  if (index < 0 && required !== false) {
    throw new HttpError(500, 'Cabeçalho obrigatório "' + name + '" não encontrado na aba NOTAS_ITENS.');
  }
  return index;
}
function cellValue(row, headers, name, fallback) {
  const index = columnIndex(headers, name, false);
  return index < 0 || row[index] == null ? (fallback == null ? "" : fallback) : row[index];
}
async function readNotesTable(env) {
  const values = await readValues(env, "'NOTAS_ITENS'!A:ZZ");
  if (!values.length) throw new HttpError(500, "A aba NOTAS_ITENS não possui cabeçalhos.");
  return { headers: buildHeaderMap(values[0]), rows: values.slice(1) };
}
async function readReceivingOptions(env) {
  const values = await readValues(env, "'OPCOES'!A:Z");
  if (!values.length) throw new HttpError(500, "A aba OPCOES não possui cabeçalhos.");
  const headers = buildHeaderMap(values[0]);
  const fields = ["FORNECEDOR", "CENTRO", "DEPOSITO", "PARCEIRA", "CIDADE", "AREA"];
  const result = {};
  fields.forEach(function(name) {
    const index = columnIndex(headers, name, false);
    result[name] = index < 0 ? [] : Array.from(new Set(values.slice(1)
      .map(function(row) { return String(row[index] == null ? "" : row[index]).trim(); })
      .filter(Boolean)));
  });
  return result;
}
async function searchInvoice(env, key) {
  const table = await readNotesTable(env);
  const keyIndex = columnIndex(table.headers, "CHAVE");
  const idIndex = columnIndex(table.headers, "ID");
  const result = [];
  table.rows.forEach(function(row, index) {
    const shown = Array.isArray(row) ? row : [];
    if (digitsOnly(shown[keyIndex]) !== key) return;
    result.push({
      id: String(shown[idIndex] == null ? "" : shown[idIndex]).trim(),
      ID: String(shown[idIndex] == null ? "" : shown[idIndex]).trim(),
      rowNumber: index + 2,
      FORNECEDOR: String(cellValue(shown, table.headers, "FORNECEDOR")),
      CNPJ: String(cellValue(shown, table.headers, "CNPJ")),
      NF: String(cellValue(shown, table.headers, "NF")),
      EMISSAO: String(cellValue(shown, table.headers, "EMISSAO")),
      MATERIAL: String(cellValue(shown, table.headers, "MATERIAL")),
      DESCRICAO: String(cellValue(shown, table.headers, "DESCRICAO")),
      "QTD NF": toNumber(cellValue(shown, table.headers, "QTD NF")),
      CENTRO: String(cellValue(shown, table.headers, "CENTRO")),
      DEPOSITO: String(cellValue(shown, table.headers, "DEPOSITO")),
      RECEBIDO: normalizeReceived(cellValue(shown, table.headers, "RECEBIDO")),
      ANEXOS: String(cellValue(shown, table.headers, "ANEXOS")),
      STATUS: String(cellValue(shown, table.headers, "STATUS", "AGUARDANDO CONFIRMACAO") || "AGUARDANDO CONFIRMACAO"),
      MIGO: String(cellValue(shown, table.headers, "MIGO")),
      MIRO: String(cellValue(shown, table.headers, "MIRO")),
      "PEDIDO SAP TRANSF.": String(cellValue(shown, table.headers, "PEDIDO SAP TRANSF.")),
      "DOC. ATENDIMENTO": String(cellValue(shown, table.headers, "DOC. ATENDIMENTO")),
      "DATA ENTREGA": String(cellValue(shown, table.headers, "DATA ENTREGA")),
      PARCEIRA: String(cellValue(shown, table.headers, "PARCEIRA")),
      CIDADE: String(cellValue(shown, table.headers, "CIDADE")),
      AREA: String(cellValue(shown, table.headers, "AREA")),
      PEP: String(cellValue(shown, table.headers, "PEP")),
      RESERVA: String(cellValue(shown, table.headers, "RESERVA")),
      OBS: String(cellValue(shown, table.headers, "OBS"))
    });
  });
  return result;
}
async function readHistoryStatuses(env, requestedKeys) {
  if (!Array.isArray(requestedKeys)) throw new HttpError(400, "Lista de notas do histórico inválida.");
  if (requestedKeys.length > 30) throw new HttpError(400, "O histórico permite consultar até 30 notas por vez.");
  const keys = Array.from(new Set(requestedKeys.map(function(value) {
    return String(value == null ? "" : value).replace(/\D/g, "");
  })));
  if (keys.some(function(value) { return !/^\d{44}$/.test(value); })) {
    throw new HttpError(400, "O histórico contém uma chave de nota inválida.");
  }
  if (!keys.length) return [];
  const table = await readNotesTable(env);
  const keyIndex = columnIndex(table.headers, "CHAVE");
  const statusIndex = columnIndex(table.headers, "STATUS", false);
  const grouped = new Map();
  table.rows.forEach(function(row) {
    const shown = Array.isArray(row) ? row : [];
    const key = String(shown[keyIndex] == null ? "" : shown[keyIndex]).replace(/\D/g, "");
    if (!keys.includes(key)) return;
    const statuses = grouped.get(key) || [];
    statuses.push(statusIndex < 0 ? "" : String(shown[statusIndex] == null ? "" : shown[statusIndex]).trim().toLocaleUpperCase("pt-BR"));
    grouped.set(key, statuses);
  });
  return keys.map(function(key) {
    const statuses = grouped.get(key) || [];
    return {
      key: key,
      regularizada: statuses.length > 0 && statuses.every(function(status) { return status === "REGULARIZADA"; })
    };
  });
}

async function updateInvoice(env, key, requested, user, receivingData) {
  const hasReceivingData = receivingData && typeof receivingData === "object";
  if (!Array.isArray(requested) || (requested.length === 0 && !hasReceivingData)) throw new HttpError(400, "Nenhuma alteração informada para atualização.");
  if (requested.length > 200) throw new HttpError(400, "O limite por operação é de 200 itens.");

  const table = await readNotesTable(env);
  const idIndex = columnIndex(table.headers, "ID");
  const keyIndex = columnIndex(table.headers, "CHAVE");
  const materialIndex = columnIndex(table.headers, "MATERIAL");
  const receivedIndex = columnIndex(table.headers, "RECEBIDO");
  const statusIndex = columnIndex(table.headers, "STATUS");
  const sheets = await getSheetMetadata(env);
  const dataSheet = sheets.find(function(sheet) { return sheet.title === "NOTAS_ITENS"; });
  if (!dataSheet) throw new HttpError(500, "Aba NOTAS_ITENS não encontrada.");
  const auditSheet = await ensureAuditSheet(env, sheets);
  const auditValues = await readValues(env, "'AUDITORIA'!A:J");
  const updates = [];
  const seenIds = new Set();
  const seenRows = new Set();

  let maxNumericId = 0;
  table.rows.forEach(function(row) {
    const raw = String((Array.isArray(row) ? row[idIndex] : "") == null ? "" : row[idIndex]).trim();
    if (/^\d+$/.test(raw)) {
      const numeric = Number(raw);
      if (Number.isSafeInteger(numeric) && numeric > maxNumericId) maxNumericId = numeric;
    }
  });

  requested.forEach(function(item) {
    const itemId = String(item && item.id != null ? item.id : "").trim();
    const suppliedRowNumber = Number(item && item.rowNumber);
    const hasRowNumber = Number.isSafeInteger(suppliedRowNumber) && suppliedRowNumber >= 2;
    if (!itemId && !hasRowNumber) {
      throw new HttpError(400, "Item sem ID e sem referência de linha. Consulte a nota novamente.");
    }
    if (itemId && seenIds.has(itemId)) throw new HttpError(400, "O mesmo ID de item foi enviado mais de uma vez.");
    if (itemId) seenIds.add(itemId);

    const received = item.recebido === true || String(item.recebido).trim().toUpperCase() === "SIM";

    let matches = [];
    if (hasRowNumber) {
      const rowIndex = suppliedRowNumber - 2;
      const row = table.rows[rowIndex];
      const shown = Array.isArray(row) ? row : [];
      const rowKey = digitsOnly(shown[keyIndex]);
      const rowId = String(shown[idIndex] == null ? "" : shown[idIndex]).trim();
      if (row && rowKey === key && (!itemId || rowId === itemId)) {
        matches.push({ rowNumber: suppliedRowNumber, row: shown });
      }
    } else {
      table.rows.forEach(function(row, index) {
        const shown = Array.isArray(row) ? row : [];
        const rowId = String(shown[idIndex] == null ? "" : shown[idIndex]).trim();
        if (rowId === itemId && digitsOnly(shown[keyIndex]) === key) {
          matches.push({ rowNumber: index + 2, row: shown });
        }
      });
    }
    if (matches.length !== 1) {
      throw new HttpError(409, matches.length > 1 ? "ID de item duplicado para esta nota." : "Item não encontrado para esta chave. Consulte a nota novamente.");
    }

    const found = matches[0];
    if (seenRows.has(found.rowNumber)) throw new HttpError(400, "A solicitação contém uma linha repetida.");
    seenRows.add(found.rowNumber);

    if (Object.prototype.hasOwnProperty.call(item, "expectedRecebido")) {
      const expectedReceived = item.expectedRecebido === true;
      if (normalizeReceived(found.row[receivedIndex]) !== expectedReceived) throw new HttpError(409, "conflict");
    }

    const currentId = String(found.row[idIndex] == null ? "" : found.row[idIndex]).trim();
    let finalId = currentId;
    if (!finalId) {
      maxNumericId += 1;
      finalId = String(maxNumericId).padStart(6, "0");
    }
    updates.push({
      rowNumber: found.rowNumber,
      id: finalId,
      assignId: !currentId,
      material: String(found.row[materialIndex] || ""),
      previousReceived: normalizeReceived(found.row[receivedIndex]),
      previousStatus: String(found.row[statusIndex] || "AGUARDANDO CONFIRMACAO"),
      received: received
    });
  });

  const headerRequests = [];
  const receivingUpdates = [];
  if (hasReceivingData) {
    const optionLists = await readReceivingOptions(env);
    const area = String(receivingData.AREA || "").trim().toUpperCase();
    if (!area || !["RD", "AT"].includes(area) ||
        !(optionLists.AREA || []).some(function(value) { return String(value).trim().toUpperCase() === area; })) {
      throw new HttpError(400, "Selecione uma ÁREA válida na aba OPCOES.");
    }
    const receivingFields = [
      { name: "DATA ENTREGA", value: String(receivingData.dataRecebimento || "").trim() },
      { name: "AREA", value: area }
    ];
    if (area === "RD") {
      receivingFields.push(
        { name: "CENTRO", value: String(receivingData.CENTRO || "").trim() },
        { name: "DEPOSITO", value: String(receivingData.DEPOSITO || "").trim() },
        { name: "PARCEIRA", value: String(receivingData.PARCEIRA || "").trim() },
        { name: "CIDADE", value: String(receivingData.CIDADE || "").trim() }
      );
    } else {
      receivingFields.push(
        { name: "PEP", value: String(receivingData.PEP || "").trim() },
        { name: "RESERVA", value: String(receivingData.RESERVA || "").trim() }
      );
    }
    const dateValue = receivingFields[0].value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateValue)) throw new HttpError(400, "Informe uma DATA RECEBIMENTO válida.");
    const [year, month, day] = dateValue.split("-").map(Number);
    const dateCheck = new Date(Date.UTC(year, month - 1, day));
    if (dateCheck.getUTCFullYear() !== year || dateCheck.getUTCMonth() !== month - 1 || dateCheck.getUTCDate() !== day) {
      throw new HttpError(400, "DATA RECEBIMENTO inválida.");
    }
    const currentYear = Number(new Intl.DateTimeFormat("en", { timeZone: "America/Sao_Paulo", year: "numeric" }).format(new Date()));
    if (year < currentYear - 1 || year > currentYear) throw new HttpError(400, "DATA RECEBIMENTO deve estar no ano atual ou no anterior.");
    receivingFields[0].value = String(day).padStart(2, "0") + "/" + String(month).padStart(2, "0") + "/" + year;

    if (area === "RD") {
      receivingFields.slice(2).forEach(function(field) {
        if (!field.value) throw new HttpError(400, "Preencha o campo " + field.name + " para a área RD.");
        if (!(optionLists[field.name] || []).includes(field.value)) {
          throw new HttpError(400, "Valor não permitido para " + field.name + ". Selecione uma opção da aba OPCOES.");
        }
      });
    } else {
      receivingFields.slice(2).forEach(function(field) {
        if (!field.value) throw new HttpError(400, "Preencha o campo " + field.name + " para a área AT.");
        if (field.value.length > 120) throw new HttpError(400, field.name + " deve ter no máximo 120 caracteres.");
      });
    }

    // Garante os cabeçalhos AREA, PEP e RESERVA sem sobrescrever colunas já existentes.
    const columnsToEnsure = ["AREA"].concat(area === "AT" ? ["PEP", "RESERVA"] : []);
    const missingColumns = columnsToEnsure.filter(function(name) {
      return columnIndex(table.headers, name, false) < 0;
    });
    if (missingColumns.length) {
      let nextColumn = Object.keys(table.headers).reduce(function(maximum, name) {
        return Math.max(maximum, table.headers[name]);
      }, -1) + 1;
      headerRequests.push({
        appendDimension: { sheetId: dataSheet.sheetId, dimension: "COLUMNS", length: missingColumns.length }
      });
      missingColumns.forEach(function(name) {
        const column = nextColumn++;
        headerRequests.push({
          updateCells: {
            range: {
              sheetId: dataSheet.sheetId,
              startRowIndex: 0,
              endRowIndex: 1,
              startColumnIndex: column,
              endColumnIndex: column + 1
            },
            rows: [{ values: [asCell(name)] }],
            fields: "userEnteredValue"
          }
        });
        table.headers[normalizeHeader(name)] = column;
      });
    }

    const receivingIndexes = receivingFields.map(function(field) {
      return columnIndex(table.headers, field.name);
    });
    const observationIndex = columnIndex(table.headers, "OBS");
    const observationValue = String(receivingData.observacao == null ? "" : receivingData.observacao);
    if (observationValue.length > 200) throw new HttpError(400, "OBSERVAÇÕES deve ter no máximo 200 caracteres.");
    table.rows.forEach(function(row, index) {
      const shown = Array.isArray(row) ? row : [];
      if (digitsOnly(shown[keyIndex]) !== key) return;
      receivingUpdates.push({
        rowNumber: index + 2,
        fields: receivingFields.map(function(field, fieldIndex) {
          return { column: receivingIndexes[fieldIndex], value: field.value };
        }).concat([{ column: observationIndex, value: observationValue }])
      });
    });
    if (!receivingUpdates.length) throw new HttpError(404, "Nenhuma linha encontrada para gravar os dados do recebimento.");
  }

  const requests = headerRequests.slice();
  if (auditSheet.hidden !== true) {
    requests.push({ updateSheetProperties: {
      properties: { sheetId: auditSheet.sheetId, hidden: true }, fields: "hidden"
    } });
  }

  receivingUpdates.forEach(function(item) {
    item.fields.forEach(function(field) {
      requests.push({ updateCells: {
        range: {
          sheetId: dataSheet.sheetId,
          startRowIndex: item.rowNumber - 1,
          endRowIndex: item.rowNumber,
          startColumnIndex: field.column,
          endColumnIndex: field.column + 1
        },
        rows: [{ values: [asCell(field.value)] }],
        fields: "userEnteredValue"
      } });
    });
  });

  updates.forEach(function(item) {
    const fields = [
      { column: receivedIndex, value: item.received ? "SIM" : "NÃO" },
      { column: statusIndex, value: item.received ? "RECEBIDO" : "AGUARDANDO CONFIRMACAO" }
    ];
    if (item.assignId) fields.push({ column: idIndex, value: item.id });
    fields.forEach(function(field) {
      requests.push({ updateCells: {
        range: {
          sheetId: dataSheet.sheetId,
          startRowIndex: item.rowNumber - 1,
          endRowIndex: item.rowNumber,
          startColumnIndex: field.column,
          endColumnIndex: field.column + 1
        },
        rows: [{ values: [asCell(field.value)] }],
        fields: "userEnteredValue"
      } });
    });
  });

  requests.push({ setDataValidation: {
    range: {
      sheetId: dataSheet.sheetId,
      startRowIndex: 1,
      endRowIndex: 10000,
      startColumnIndex: statusIndex,
      endColumnIndex: statusIndex + 1
    },
    rule: {
      condition: {
        type: "ONE_OF_LIST",
        values: [
          { userEnteredValue: "AGUARDANDO CONFIRMACAO" },
          { userEnteredValue: "RECEBIDO" }
        ]
      },
      strict: true,
      showCustomUi: true
    }
  } });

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

  if (updates.length) {
    const auditRows = updates.map(function(item) {
      return [
        makeAuditTimestamp(), user.email, key, item.rowNumber, item.id, item.material,
        item.previousReceived ? "Sim" : "Não", item.received ? "Sim" : "Não",
        "", ""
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
  }

  await googleApi(env, ":batchUpdate", {
    method: "POST",
    body: { requests: requests, includeSpreadsheetInResponse: false }
  });

  return updates.map(function(item) {
    return { id: item.id, rowNumber: item.rowNumber, recebido: item.received };
  });
}

function safeDriveName(value) {
  return String(value || "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 150) || "NOTA";
}

async function ensureAttachmentAuditSheet(env, sheets) {
  let audit = sheets.find(function(sheet) { return sheet.title === "AUDITORIA_ANEXOS"; });
  if (audit) return audit;
  const result = await googleApi(env, ":batchUpdate", {
    method: "POST",
    body: { requests: [{ addSheet: { properties: {
      title: "AUDITORIA_ANEXOS", hidden: true,
      gridProperties: { rowCount: 1000, columnCount: 8 }
    } } }] }
  });
  const created = result.replies && result.replies[0] && result.replies[0].addSheet;
  if (created && created.properties) return created.properties;
  const refreshed = await getSheetMetadata(env);
  audit = refreshed.find(function(sheet) { return sheet.title === "AUDITORIA_ANEXOS"; });
  if (!audit) throw new HttpError(502, "Não foi possível preparar a auditoria dos anexos.");
  return audit;
}

async function uploadInvoiceAttachment(env, body, user) {
  const key = normalizeKey(body.chave);
  const base64 = String(body.pdfBase64 || "");
  if (!base64 || base64.length > 14 * 1024 * 1024) {
    throw new HttpError(413, "O PDF está vazio ou ultrapassa o limite de 10 MB.");
  }
  let binary;
  try { binary = atob(base64.replace(/^data:application\/pdf;base64,/i, "")); }
  catch (_) { throw new HttpError(400, "O arquivo PDF está em formato inválido."); }
  if (binary.length < 8 || binary.length > 10 * 1024 * 1024 || binary.slice(0, 5) !== "%PDF-") {
    throw new HttpError(400, "O arquivo enviado não é um PDF válido ou excede 10 MB.");
  }
  if (!body.driveFolderId || body.driveFolderId !== env.DRIVE_FOLDER_ID || !body.driveAccessToken) {
    throw new HttpError(503, "A pasta ANEXOS ainda não está vinculada ao Google Drive.");
  }

  const table = await readNotesTable(env);
  const keyIndex = columnIndex(table.headers, "CHAVE");
  const invoiceIndex = columnIndex(table.headers, "NF");
  const supplierIndex = columnIndex(table.headers, "FORNECEDOR");
  const attachmentIndex = columnIndex(table.headers, "ANEXOS");
  const matches = [];
  table.rows.forEach(function(row, index) {
    const shown = Array.isArray(row) ? row : [];
    if (digitsOnly(shown[keyIndex]) !== key) return;
    matches.push({ rowNumber: index + 2, row: shown });
  });
  if (!matches.length) throw new HttpError(404, "Nota fiscal não encontrada para anexar o PDF.");
  const invoiceNumber = String(matches[0].row[invoiceIndex] || "").trim();
  const supplier = String(matches[0].row[supplierIndex] || "").trim();
  if (!invoiceNumber || !supplier) throw new HttpError(422, "A nota não possui número ou fornecedor para nomear o PDF.");
  if (matches.some(function(item) {
    return String(item.row[invoiceIndex] || "").trim() !== invoiceNumber ||
      String(item.row[supplierIndex] || "").trim() !== supplier;
  })) throw new HttpError(409, "A chave está associada a dados divergentes na planilha.");
  if (matches.some(function(item) { return String(item.row[attachmentIndex] || "").trim(); })) {
    throw new HttpError(409, "Esta nota já possui um PDF anexado na coluna ANEXOS.");
  }

  const filename = safeDriveName(invoiceNumber) + "_" + safeDriveName(supplier) + ".pdf";
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const boundary = "----PostesDrive" + crypto.randomUUID().replace(/-/g, "");
  const prefix = encoder.encode(
    "--" + boundary + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" +
    JSON.stringify({ name: filename, mimeType: "application/pdf", parents: [body.driveFolderId] }) +
    "\r\n--" + boundary + "\r\nContent-Type: application/pdf\r\n\r\n"
  );
  const suffix = encoder.encode("\r\n--" + boundary + "--");
  const multipart = new Uint8Array(prefix.length + bytes.length + suffix.length);
  multipart.set(prefix, 0);
  multipart.set(bytes, prefix.length);
  multipart.set(suffix, prefix.length + bytes.length);

  const driveResponse = await fetch(
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink,mimeType,size",
    {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + body.driveAccessToken,
        "Content-Type": "multipart/related; boundary=" + boundary
      },
      body: multipart
    }
  );
  const driveFile = await driveResponse.json().catch(() => ({}));
  if (!driveResponse.ok || !driveFile.id || !driveFile.webViewLink) {
    throw new HttpError(502, "O Google Drive não concluiu o envio do PDF. Nenhuma célula da planilha foi alterada.");
  }

  try {
    const sheets = await getSheetMetadata(env);
    const dataSheet = sheets.find(function(sheet) { return sheet.title === "NOTAS_ITENS"; });
    if (!dataSheet) throw new HttpError(500, "Aba NOTAS_ITENS não encontrada.");
    const auditSheet = await ensureAttachmentAuditSheet(env, sheets);
    const auditValues = await readValues(env, "'AUDITORIA_ANEXOS'!A:H");
    const requests = [];
    if (auditSheet.hidden !== true) {
      requests.push({ updateSheetProperties: {
        properties: { sheetId: auditSheet.sheetId, hidden: true }, fields: "hidden"
      } });
    }
    matches.forEach(function(item) {
      requests.push({ updateCells: {
        range: {
          sheetId: dataSheet.sheetId,
          startRowIndex: item.rowNumber - 1,
          endRowIndex: item.rowNumber,
          startColumnIndex: attachmentIndex,
          endColumnIndex: attachmentIndex + 1
        },
        rows: [{ values: [{
          userEnteredValue: { stringValue: safeDriveName(invoiceNumber) + "_" + safeDriveName(supplier) },
          textFormatRuns: [{
            startIndex: 0,
            format: { link: { uri: driveFile.webViewLink } }
          }]
        }] }],
        fields: "userEnteredValue,textFormatRuns"
      } });
    });
    const auditStart = auditValues.length || 1;
    if (auditValues.length === 0) {
      requests.push({ updateCells: {
        range: { sheetId: auditSheet.sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 8 },
        rows: [{ values: ["DATA/HORA","USUÁRIO","CHAVE","NOTA","FORNECEDOR","ARQUIVO","DRIVE ID","LINHAS"].map(asCell) }],
        fields: "userEnteredValue"
      } });
    }
    const auditRow = [
      makeAuditTimestamp(), user.email, key, invoiceNumber, supplier,
      filename, driveFile.id, matches.length
    ];
    requests.push({ updateCells: {
      range: {
        sheetId: auditSheet.sheetId,
        startRowIndex: auditStart,
        endRowIndex: auditStart + 1,
        startColumnIndex: 0,
        endColumnIndex: 8
      },
      rows: [{ values: auditRow.map(asCell) }],
      fields: "userEnteredValue"
    } });
    await googleApi(env, ":batchUpdate", {
      method: "POST",
      body: { requests: requests, includeSpreadsheetInResponse: false }
    });
  } catch (error) {
    await fetch("https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(driveFile.id), {
      method: "DELETE",
      headers: { "Authorization": "Bearer " + body.driveAccessToken }
    }).catch(function() {});
    throw error;
  }
  return { name: filename, url: driveFile.webViewLink, lines: matches.length };
}

async function executeAction(env, body) {
  if (body.action === "opcoes") return await readReceivingOptions(env);
  if (body.action === "historicoStatus") return await readHistoryStatuses(env, body.chaves);
  const key = normalizeKey(body.chave);
  if (body.action === "buscar") return await searchInvoice(env, key);
  if (body.action === "atualizar") return await updateInvoice(env, key, body.itens, body.user, body.dadosRecebimento);
  if (body.action === "anexar") return await uploadInvoiceAttachment(env, body, body.user);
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


function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function htmlPage(title, message) {
  return new Response(
    "<!doctype html><html lang=\"pt-BR\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>" +
    title +
    "</title><body style=\"font:16px system-ui;max-width:560px;margin:10vh auto;padding:24px;color:#17324d\"><h2>" +
    title +
    "</h2><p>" + message +
    "</p></body></html>",
    { status: 200, headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff"
    } }
  );
}

function safeEqual(a, b) {
  const left = encoder.encode(String(a || ""));
  const right = encoder.encode(String(b || ""));
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i];
  return diff === 0;
}

async function getOAuthGate(env) {
  const id = env.SHEET_GATE.idFromName("recebimento-postes-planilha");
  return env.SHEET_GATE.get(id);
}

async function startDriveOAuth(request, env) {
  if (request.method === "GET") {
    return new Response(
      "<!doctype html><html lang=\"pt-BR\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Autorizar Drive</title><body style=\"font:16px system-ui;max-width:480px;margin:10vh auto;padding:24px;color:#17324d\"><h2>Configuração do Google Drive</h2><p>Informe a chave temporária de configuração fornecida pelo administrador do sistema.</p><form method=\"post\"><label>Chave de configuração<br><input name=\"setupKey\" type=\"password\" required autocomplete=\"off\" style=\"width:100%;padding:12px;margin:8px 0 16px;box-sizing:border-box\"></label><button style=\"padding:12px 18px\">Continuar para Google</button></form></body></html>",
      { status: 200, headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff"
      } }
    );
  }

  if (request.method !== "POST") {
    return new Response("Método não permitido.", { status: 405 });
  }
  if (!env.GOOGLE_OAUTH_CLIENT_ID || !env.GOOGLE_OAUTH_CLIENT_SECRET || !env.GOOGLE_OAUTH_SETUP_KEY) {
    return htmlPage("Configuração incompleta", "O cliente OAuth e a chave temporária ainda precisam ser configurados no Cloudflare.");
  }

  const form = await request.formData();
  const supplied = String(form.get("setupKey") || "");
  if (!safeEqual(supplied, env.GOOGLE_OAUTH_SETUP_KEY)) {
    return new Response("Chave de configuração inválida.", { status: 403 });
  }

  const random = new Uint8Array(32);
  crypto.getRandomValues(random);
  const state = base64UrlBytes(random);
  const gate = await getOAuthGate(env);
  const saved = await gate.fetch("https://sheet-gate.internal/oauth/state", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ state: state, createdAt: Date.now() })
  });
  if (!saved.ok) throw new HttpError(500, "Não foi possível iniciar a autorização segura.");

  const redirectUri = new URL("/oauth/callback", request.url).toString();
  const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authUrl.search = new URLSearchParams({
    client_id: env.GOOGLE_OAUTH_CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "openid email https://www.googleapis.com/auth/drive.file",
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state: state,
    login_hint: env.GOOGLE_DRIVE_OWNER_EMAIL || ""
  }).toString();

  return Response.redirect(authUrl.toString(), 302);
}

async function finishDriveOAuth(request, env) {
  const url = new URL(request.url);
  const oauthError = url.searchParams.get("error");
  if (oauthError) return htmlPage("Autorização não concluída", "O Google não concedeu a autorização. Nenhuma alteração foi feita.");

  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state) {
    return new Response("Resposta OAuth incompleta.", { status: 400 });
  }
  if (!env.GOOGLE_OAUTH_CLIENT_ID || !env.GOOGLE_OAUTH_CLIENT_SECRET) {
    return htmlPage("Configuração incompleta", "As credenciais do cliente OAuth ainda não estão configuradas no Cloudflare.");
  }

  const gate = await getOAuthGate(env);
  const checked = await gate.fetch("https://sheet-gate.internal/oauth/state?state=" + encodeURIComponent(state));
  if (!checked.ok) return new Response("Estado OAuth inválido ou expirado. Reinicie a autorização.", { status: 400 });
  const tokenForm = new URLSearchParams({
    code: code,
    client_id: env.GOOGLE_OAUTH_CLIENT_ID,
    client_secret: env.GOOGLE_OAUTH_CLIENT_SECRET,
    redirect_uri: new URL("/oauth/callback", request.url).toString(),
    grant_type: "authorization_code"
  });

  const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: tokenForm
  });
  const tokens = await tokenResponse.json().catch(() => ({}));
  if (!tokenResponse.ok || !tokens.access_token) {
    return htmlPage("Falha na autorização", "O Google não concluiu a troca do código. Confira o Client ID, Client Secret e o URI de redirecionamento.");
  }

  const infoResponse = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { "Authorization": "Bearer " + tokens.access_token }
  });
  const info = await infoResponse.json().catch(() => ({}));
  const email = String(info.email || "").trim().toLowerCase();
  const expected = String(env.GOOGLE_DRIVE_OWNER_EMAIL || "").trim().toLowerCase();
  if (!infoResponse.ok || !email || info.email_verified !== true || (expected && email !== expected)) {
    return htmlPage("Conta Google não autorizada", "A autorização deve ser concluída pela conta Google proprietária da pasta de anexos.");
  }

  if (!tokens.refresh_token) {
    return htmlPage("Token permanente não recebido", "O Google não retornou um refresh token. Revogue a autorização deste aplicativo na sua Conta Google e repita a configuração com consentimento.");
  }

  const stored = await gate.fetch("https://sheet-gate.internal/oauth/token", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      refreshToken: tokens.refresh_token,
      email: email,
      grantedScope: String(tokens.scope || "")
    })
  });
  if (!stored.ok) return htmlPage("Falha ao guardar a autorização", "O token foi recebido, mas não foi possível guardá-lo no armazenamento privado do Worker.");

  return htmlPage("Google Drive autorizado", "A conta " + escapeHtml(email) + " foi conectada com sucesso. Você já pode fechar esta janela.");
}

async function getGoogleDriveAccessToken(env) {
  const gate = await getOAuthGate(env);
  const response = await gate.fetch("https://sheet-gate.internal/oauth/token");
  if (!response.ok) throw new HttpError(503, "A conta proprietária ainda não autorizou o Google Drive.");
  const saved = await response.json();
  if (!saved.refreshToken) throw new HttpError(503, "A autorização do Google Drive não está configurada.");

  const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.GOOGLE_OAUTH_CLIENT_ID,
      client_secret: env.GOOGLE_OAUTH_CLIENT_SECRET,
      refresh_token: saved.refreshToken,
      grant_type: "refresh_token"
    })
  });
  const result = await tokenResponse.json().catch(() => ({}));
  if (!tokenResponse.ok || !result.access_token) {
    throw new HttpError(502, "Não foi possível renovar a autorização do Google Drive. Reconecte a conta proprietária.");
  }
  return { accessToken: result.access_token, email: saved.email };
}


async function startDrivePicker(request, env) {
  if (request.method === "GET") {
    return new Response(
      "<!doctype html><html lang=\"pt-BR\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Vincular pasta de anexos</title><body style=\"font:16px system-ui;max-width:480px;margin:10vh auto;padding:24px;color:#17324d\"><h2>Vincular pasta ANEXOS</h2><p>Informe a mesma chave temporária usada na autorização do Google Drive.</p><form method=\"post\"><label>Chave de configuração<br><input name=\"setupKey\" type=\"password\" required autocomplete=\"off\" style=\"width:100%;padding:12px;margin:8px 0 16px;box-sizing:border-box\"></label><button style=\"padding:12px 18px\">Abrir seletor do Google Drive</button></form></body></html>",
      { status: 200, headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff"
      } }
    );
  }
  if (request.method !== "POST") return new Response("Método não permitido.", { status: 405 });
  if (!env.GOOGLE_PICKER_API_KEY || !env.GOOGLE_OAUTH_SETUP_KEY || !env.DRIVE_FOLDER_ID) {
    return htmlPage("Configuração incompleta", "A chave do Google Picker ainda não foi cadastrada no Cloudflare.");
  }
  const form = await request.formData();
  if (!safeEqual(String(form.get("setupKey") || ""), env.GOOGLE_OAUTH_SETUP_KEY)) {
    return new Response("Chave de configuração inválida.", { status: 403 });
  }

  const drive = await getGoogleDriveAccessToken(env);
  const random = new Uint8Array(32);
  crypto.getRandomValues(random);
  const session = base64UrlBytes(random);
  const gate = await getOAuthGate(env);
  const saved = await gate.fetch("https://sheet-gate.internal/oauth/picker-session", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ session: session, createdAt: Date.now() })
  });
  if (!saved.ok) throw new HttpError(500, "Não foi possível iniciar o seletor de pastas.");

  const tokenJson = JSON.stringify(drive.accessToken);
  const keyJson = JSON.stringify(env.GOOGLE_PICKER_API_KEY);
  const sessionJson = JSON.stringify(session);
  const appIdJson = JSON.stringify("63346973849");
  const html = `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Selecionar pasta ANEXOS</title>
  <body style="font:16px system-ui;max-width:620px;margin:8vh auto;padding:24px;color:#17324d"><h2>Selecione a pasta ANEXOS</h2><p>Na janela do Google Drive, escolha a pasta <strong>ANEXOS</strong> e confirme a seleção.</p><p id="status">Carregando seletor do Google Drive…</p><button id="open" hidden style="padding:12px 18px">Abrir seletor</button>
  <script>
  const accessToken=${tokenJson}, apiKey=${keyJson}, session=${sessionJson}, appId=${appIdJson};
  const statusNode=document.getElementById("status"), openButton=document.getElementById("open");
  function message(value){statusNode.textContent=value}
  function pickerCallback(data){
    if(data.action===google.picker.Action.CANCEL){message("Seleção cancelada. Você pode abrir o seletor novamente.");openButton.hidden=false;return}
    if(data.action!==google.picker.Action.PICKED)return;
    const doc=data.docs&&data.docs[0];
    if(!doc){message("Nenhuma pasta foi selecionada.");return}
    if(doc.mimeType!=="application/vnd.google-apps.folder"){message("Selecione uma pasta, não um arquivo.");openButton.hidden=false;return}
    message("Validando a pasta selecionada…");
    fetch("/oauth/folder",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({session:session,folderId:doc.id,mimeType:doc.mimeType})})
      .then(async response=>{const result=await response.json();if(!response.ok||!result.ok)throw new Error(result.error||"Não foi possível vincular a pasta.");message("Pasta ANEXOS vinculada com sucesso. Você já pode fechar esta janela.")})
      .catch(error=>message(error.message||"Falha ao validar a pasta."));
  }
  function openPicker(){
    const view=new google.picker.DocsView(google.picker.ViewId.FOLDERS).setIncludeFolders(true).setSelectFolderEnabled(true).setMimeTypes("application/vnd.google-apps.folder");
    new google.picker.PickerBuilder().setAppId(appId).setDeveloperKey(apiKey).setOAuthToken(accessToken).addView(view).setCallback(pickerCallback).setTitle("Selecione a pasta ANEXOS").build().setVisible(true);
    openButton.hidden=true;
  }
  function onPickerLoaded(){openButton.hidden=false;message("Pronto para selecionar a pasta ANEXOS.");openButton.onclick=openPicker;openPicker()}
  window.gapiLoaded=()=>gapi.load("picker",{callback:onPickerLoaded});
  </script><script async defer src="https://apis.google.com/js/api.js?onload=gapiLoaded"></script></body></html>`;
  return new Response(html, { status: 200, headers: {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY"
  } });
}

async function savePickedDriveFolder(request, env) {
  if (request.method !== "POST") return json({ ok: false, error: "Método não permitido." }, 405);
  const origin = request.headers.get("Origin") || "";
  if (origin && origin !== new URL(request.url).origin) return json({ ok: false, error: "Origem não autorizada." }, 403);
  const body = await request.json().catch(() => ({}));
  const session = String(body.session || "");
  const folderId = String(body.folderId || "");
  if (!session || !folderId || body.mimeType !== "application/vnd.google-apps.folder") {
    return json({ ok: false, error: "Selecione uma pasta válida." }, 400);
  }
  if (!safeEqual(folderId, env.DRIVE_FOLDER_ID || "")) {
    return json({ ok: false, error: "A pasta selecionada não corresponde à pasta ANEXOS configurada." }, 403);
  }
  const gate = await getOAuthGate(env);
  const claimed = await gate.fetch("https://sheet-gate.internal/oauth/picker-session?session=" + encodeURIComponent(session));
  if (!claimed.ok) return json({ ok: false, error: "Sessão expirada. Reinicie a vinculação da pasta." }, 403);

  const drive = await getGoogleDriveAccessToken(env);
  const response = await fetch("https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(folderId) + "?fields=id,name,mimeType", {
    headers: { "Authorization": "Bearer " + drive.accessToken }
  });
  const folder = await response.json().catch(() => ({}));
  if (!response.ok || folder.id !== folderId || folder.mimeType !== "application/vnd.google-apps.folder") {
    return json({ ok: false, error: "O Google Drive não confirmou o acesso à pasta selecionada." }, 403);
  }
  const stored = await gate.fetch("https://sheet-gate.internal/oauth/folder", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ folderId: folderId, name: String(folder.name || "ANEXOS"), email: drive.email, linkedAt: Date.now() })
  });
  if (!stored.ok) return json({ ok: false, error: "Não foi possível registrar a pasta no Worker." }, 500);
  return json({ ok: true, folder: String(folder.name || "ANEXOS") }, 200);
}

export default {
  async fetch(request, env) {
    const route = new URL(request.url).pathname;
    if (route === "/oauth/start") {
      try { return await startDriveOAuth(request, env); }
      catch (_) { return htmlPage("Falha ao iniciar autorização", "Não foi possível iniciar a configuração do Google Drive. Confira as variáveis do Worker."); }
    }
    if (route === "/oauth/callback") {
      try { return await finishDriveOAuth(request, env); }
      catch (_) { return htmlPage("Falha na autorização", "Ocorreu um erro ao concluir a autorização do Google Drive. Revise a configuração e tente novamente."); }
    }
    if (route === "/oauth/picker") {
      try { return await startDrivePicker(request, env); }
      catch (_) { return htmlPage("Falha ao abrir o seletor", "Não foi possível abrir o Google Picker. Confira a autorização do Drive e a chave da API."); }
    }
    if (route === "/oauth/folder") {
      try { return await savePickedDriveFolder(request, env); }
      catch (_) { return json({ ok: false, error: "Não foi possível vincular a pasta do Google Drive." }, 500); }
    }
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
      if (raw.length > 15 * 1024 * 1024) throw new HttpError(413, "Solicitação excede o limite de 15 MB.");
      let body;
      try { body = JSON.parse(raw || "{}"); }
      catch (_) { throw new HttpError(400, "Corpo da solicitação inválido."); }

      const user = await authenticateFirebase(env, body.token);
      const id = env.SHEET_GATE.idFromName("recebimento-postes-planilha");
      const gate = env.SHEET_GATE.get(id);
      let internalBody = { action: body.action, chave: body.chave, chaves: body.chaves, itens: body.itens, dadosRecebimento: body.dadosRecebimento, user: user };
      if (body.action === "anexar") {
        const folderResponse = await gate.fetch("https://sheet-gate.internal/oauth/folder");
        if (!folderResponse.ok) throw new HttpError(503, "A pasta ANEXOS ainda não foi vinculada.");
        const folder = await folderResponse.json();
        if (!folder.folderId || folder.folderId !== env.DRIVE_FOLDER_ID) throw new HttpError(503, "A pasta de anexos não está configurada corretamente.");
        const drive = await getGoogleDriveAccessToken(env);
        internalBody = Object.assign({}, internalBody, {
          pdfBase64: body.pdfBase64,
          driveFolderId: folder.folderId,
          driveAccessToken: drive.accessToken
        });
      }
      const internal = await gate.fetch("https://sheet-gate.internal/execute", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(internalBody)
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
      const internalUrl = new URL(request.url);
      if (internalUrl.pathname === "/oauth/state" && request.method === "PUT") {
        const value = await request.json();
        await this.state.storage.put("google-drive-oauth-state", value);
        return new Response("{}", { status: 200 });
      }
      if (internalUrl.pathname === "/oauth/state" && request.method === "GET") {
        const saved = await this.state.storage.get("google-drive-oauth-state");
        const supplied = internalUrl.searchParams.get("state") || "";
        if (!saved || !supplied || saved.state !== supplied || Date.now() - saved.createdAt > 10 * 60 * 1000) {
          return new Response("Estado inválido ou expirado.", { status: 400 });
        }
        await this.state.storage.delete("google-drive-oauth-state");
        return new Response("{}", { status: 200 });
      }
      if (internalUrl.pathname === "/oauth/token" && request.method === "PUT") {
        const value = await request.json();
        if (!value.refreshToken || !value.email) return new Response("Dados OAuth incompletos.", { status: 400 });
        await this.state.storage.put("google-drive-oauth-token", value);
        return new Response("{}", { status: 200 });
      }
      if (internalUrl.pathname === "/oauth/token" && request.method === "GET") {
        const saved = await this.state.storage.get("google-drive-oauth-token");
        if (!saved) return new Response("Autorização ausente.", { status: 404 });
        return new Response(JSON.stringify(saved), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (internalUrl.pathname === "/oauth/picker-session" && request.method === "PUT") {
        const value = await request.json();
        if (!value.session || !value.createdAt) return new Response("Sessão inválida.", { status: 400 });
        await this.state.storage.put("google-drive-picker-session", value);
        return new Response("{}", { status: 200 });
      }
      if (internalUrl.pathname === "/oauth/picker-session" && request.method === "GET") {
        const saved = await this.state.storage.get("google-drive-picker-session");
        const supplied = internalUrl.searchParams.get("session") || "";
        if (!saved || !supplied || saved.session !== supplied || Date.now() - saved.createdAt > 10 * 60 * 1000) {
          return new Response("Sessão inválida ou expirada.", { status: 403 });
        }
        await this.state.storage.delete("google-drive-picker-session");
        return new Response("{}", { status: 200 });
      }
      if (internalUrl.pathname === "/oauth/folder" && request.method === "PUT") {
        const value = await request.json();
        if (!value.folderId || !value.email) return new Response("Pasta inválida.", { status: 400 });
        await this.state.storage.put("google-drive-folder", value);
        return new Response("{}", { status: 200 });
      }
      if (internalUrl.pathname === "/oauth/folder" && request.method === "GET") {
        const saved = await this.state.storage.get("google-drive-folder");
        if (!saved) return new Response("Pasta não vinculada.", { status: 404 });
        return new Response(JSON.stringify(saved), { status: 200, headers: { "Content-Type": "application/json" } });
      }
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
        const weight = body.action === "atualizar" || body.action === "anexar" ? 5 : 1;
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
