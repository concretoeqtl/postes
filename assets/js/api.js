import { APPS_SCRIPT_URL } from "./config.js";

async function request(payload) {
  if (!APPS_SCRIPT_URL) throw new Error("A integração com Google Sheets ainda não foi configurada.");
  const response = await fetch(APPS_SCRIPT_URL, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify(payload)
  });
  if (!response.ok) throw new Error("Não foi possível comunicar com a base de notas.");
  const result = await response.json();
  if (!result.success) throw new Error(result.message || "Falha ao consultar a nota.");
  return result;
}

export const buscarNota = chave => request({ action: "buscarNota", chave });
export const salvarRecebimento = itens => request({ action: "salvarRecebimento", itens });