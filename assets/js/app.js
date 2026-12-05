import { observeSession, login, logout } from "./auth.js";
import { buscarNota, salvarRecebimento } from "./api.js";

const $ = id => document.getElementById(id);
const loginView = $("login-view");
const appView = $("app-view");
const authMessage = $("auth-message");

observeSession(user => {
  loginView.hidden = !!user;
  appView.hidden = !user;
});

$("login-form").addEventListener("submit", async event => {
  event.preventDefault();
  authMessage.textContent = "Validando acesso...";
  try {
    await login($("email").value.trim(), $("password").value);
    authMessage.textContent = "";
  } catch (error) {
    authMessage.textContent = error.message || "Não foi possível entrar.";
  }
});

$("logout-button").addEventListener("click", logout);

$("access-key").addEventListener("input", event => {
  event.target.value = event.target.value.replace(/\D/g, "").slice(0, 44);
});

$("invoice-form").addEventListener("submit", async event => {
  event.preventDefault();
  const chave = $("access-key").value.trim();
  const output = $("invoice-result");
  if (!/^\d{44}$/.test(chave)) {
    output.textContent = "Informe uma chave NF-e válida com 44 dígitos.";
    return;
  }
  output.textContent = "Consultando nota fiscal...";
  try {
    const data = await buscarNota(chave);
    renderItens(data.itens || []);
  } catch (error) {
    output.textContent = error.message;
  }
});

function renderItens(itens) {
  const output = $("invoice-result");
  if (!itens.length) {
    output.textContent = "Nenhum item encontrado para esta chave.";
    return;
  }
  output.replaceChildren();
  const title = document.createElement("h3");
  title.textContent = `${itens.length} itens encontrados`;
  output.append(title);
  const form = document.createElement("form");
  form.className = "items-form";
  itens.forEach((item, index) => {
    const row = document.createElement("div");
    row.className = "item-row";
    row.innerHTML = `<strong></strong><small></small><label>Recebido?</label><select><option value="NÃO">NÃO</option><option value="SIM">SIM</option></select><label>Quantidade recebida</label><input type="number" min="0" step="any" value="0">`;
    row.querySelector("strong").textContent = item.DESCRIÇÃO || item.MATERIAL || `Item ${index + 1}`;
    row.querySelector("small").textContent = `Material: ${item.MATERIAL || "—"} · Qtd. NF: ${item["QTD NF"] ?? "—"}`;
    row.dataset.id = item.ID;
    form.append(row);
  });
  const save = document.createElement("button");
  save.type = "submit";
  save.className = "primary-button";
  save.textContent = "Salvar conferência";
  form.append(save);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const updates = [...form.querySelectorAll(".item-row")].map(row => ({
      id: row.dataset.id,
      recebido: row.querySelector("select").value,
      quantidadeRecebida: Number(row.querySelector('input[type="number"]').value)
    }));
    try {
      await salvarRecebimento(updates);
      output.prepend(Object.assign(document.createElement("p"), { textContent: "Conferência salva." }));
    } catch (error) {
      output.prepend(Object.assign(document.createElement("p"), { textContent: error.message }));
    }
  });
  output.append(form);
}