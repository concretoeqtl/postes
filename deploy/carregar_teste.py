"""Carrega os itens fictícios uma vez, preservando os recebimentos existentes."""
import json
from pathlib import Path
import subprocess
from urllib.error import HTTPError
from urllib.request import Request, urlopen

projeto = "recebimento-de-postes"
base = f"projects/{projeto}/databases/(default)/documents"
api = "https://firestore.googleapis.com/v1/"
token = subprocess.check_output(["gcloud", "auth", "print-access-token"], text=True).strip()
headers = {"Authorization": "Bearer " + token, "Content-Type": "application/json"}
itens = json.loads(Path(__file__).with_name("nota-teste.json").read_text())

def campo(valor):
    if isinstance(valor, bool):
        return {"booleanValue": valor}
    if isinstance(valor, int):
        return {"integerValue": str(valor)}
    return {"stringValue": valor}

writes = []
for item in itens:
    nome = f"{base}/notas/{item['CHAVE']}/itens/{item['ID']}"
    try:
        with urlopen(Request(api + nome, headers=headers)) as response:
            continue
    except HTTPError as error:
        if error.code != 404:
            raise
    writes.append({"update": {"name": nome, "fields": {k: campo(v) for k, v in item.items()}},
                   "currentDocument": {"exists": False}})
if writes:
    req = Request(api + base + ":commit", data=json.dumps({"writes": writes}).encode(), headers=headers)
    with urlopen(req) as response:
        assert response.status == 200
print("Nota de teste disponível. Itens criados:", len(writes))
