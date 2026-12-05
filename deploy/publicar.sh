#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
projeto=recebimento-de-postes
command -v gcloud >/dev/null
if command -v firebase >/dev/null; then
  firebase deploy --project "$projeto" --only firestore:rules,hosting
else
  npx --yes firebase-tools@14 deploy --project "$projeto" --only firestore:rules,hosting
fi
python3 deploy/carregar_teste.py
