const SHEET_NAME = "NOTAS_ITENS";
const HEADER_ROW = 1;

function doPost(e) {
  try {
    const payload = JSON.parse(e.postData.contents || "{}");
    const result = payload.action === "buscarNota"
      ? buscarNota_(payload.chave)
      : payload.action === "salvarRecebimento"
        ? salvarRecebimento_(payload.itens)
        : { success: false, message: "Ação inválida." };
    return json_(result);
  } catch (error) {
    return json_({ success: false, message: error.message });
  }
}

function buscarNota_(chave) {
  if (!/^\d{44}$/.test(String(chave || ""))) throw new Error("Chave NF-e inválida.");
  const sheet = SpreadsheetApp.getActive().getSheetByName(SHEET_NAME);
  if (!sheet) throw new Error("A aba NOTAS_ITENS não foi encontrada.");
  const values = sheet.getDataRange().getDisplayValues();
  const headers = values[HEADER_ROW - 1];
  const keyIndex = headers.indexOf("CHAVE");
  if (keyIndex < 0) throw new Error("Inclua/identifique a coluna CHAVE no cabeçalho.");
  const itens = values.slice(HEADER_ROW).filter(row => row[keyIndex] === chave)
    .map(row => Object.fromEntries(headers.map((header, i) => [header, row[i]])));
  return { success: true, itens };
}

function salvarRecebimento_(itens) {
  if (!Array.isArray(itens) || !itens.length) throw new Error("Nenhum item informado.");
  const sheet = SpreadsheetApp.getActive().getSheetByName(SHEET_NAME);
  const values = sheet.getDataRange().getDisplayValues();
  const headers = values[0];
  const idCol = headers.indexOf("ID");
  const recebidoCol = headers.indexOf("RECEBIDO");
  const qtdCol = headers.indexOf("QTD RECEBIDA");
  if ([idCol, recebidoCol, qtdCol].some(i => i < 0)) throw new Error("Confira as colunas ID, RECEBIDO e QTD RECEBIDA.");
  const rowById = new Map(values.slice(1).map((row, i) => [row[idCol], i + 2]));
  itens.forEach(item => {
    const row = rowById.get(String(item.id));
    if (!row) throw new Error("Item não localizado: " + item.id);
    sheet.getRange(row, recebidoCol + 1).setValue(item.recebido);
    sheet.getRange(row, qtdCol + 1).setValue(item.quantidadeRecebida);
  });
  return { success: true };
}

function json_(data) {
  return ContentService.createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}