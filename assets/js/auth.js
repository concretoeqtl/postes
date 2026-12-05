import { initializeApp } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js";
import { getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import { FIREBASE_CONFIG } from "./config.js";

let auth = null;
if (FIREBASE_CONFIG.apiKey && FIREBASE_CONFIG.projectId) {
  auth = getAuth(initializeApp(FIREBASE_CONFIG));
}

export function observeSession(callback) {
  if (!auth) return callback(null);
  return onAuthStateChanged(auth, callback);
}
export async function login(email, password) {
  if (!auth) throw new Error("Configure o Firebase em assets/js/config.js.");
  return signInWithEmailAndPassword(auth, email, password);
}
export async function logout() {
  if (auth) await signOut(auth);
}