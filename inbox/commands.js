const COMMAND_TEMPLATES = {
  shell: { script: "id", timeout_sec: 30 },
  apk_install: { url: "https://", sha256: "", signer_sha256: "" },
  apk_uninstall: { package: "com.example.app", full: false },
  pkg_disable: { package: "com.example.app" },
  pkg_enable: { package: "com.example.app" },
  component_disable: { component: "com.example.app/.Main" },
  component_enable: { component: "com.example.app/.Main" },
  settings_put: { namespace: "system", key: "screen_off_timeout", value: "30000" },
  magisk_module_install: { url: "https://", sha256: "", id: "" },
  magisk_module_remove: { id: "module_id" },
  clear_data: { package: "com.example.app" },
  reboot: {},
  diagnostics: {},
  revert: { command_id: "" },
};

function canonical(value) {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (typeof value === "object") {
    const keys = Object.keys(value).sort();
    return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonical(value[k])).join(",") + "}";
  }
  return JSON.stringify(value);
}

function b64(bytes) {
  let s = "";
  bytes.forEach((b) => { s += String.fromCharCode(b); });
  return btoa(s);
}

function fromB64(text) {
  const raw = atob(text);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function deriveKey(passphrase, salt) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: 120000, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

function idb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("kosher-command-keys", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("keys");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbSet(key, value) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("keys", "readwrite");
    tx.objectStore("keys").put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbGet(key) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("keys", "readonly");
    const req = tx.objectStore("keys").get(key);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

function pemToSeed(pem) {
  const b64text = pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = fromB64(b64text);
  // PKCS8 Ed25519 seed is the last 32 bytes of the typical 48-byte structure.
  if (der.length >= 32) return der.slice(der.length - 32);
  throw new Error("Could not read Ed25519 seed from PEM");
}

async function savePrivateKey(pem, passphrase) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt);
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(pem));
  await idbSet("admin", { salt: Array.from(salt), iv: Array.from(iv), cipher: Array.from(new Uint8Array(cipher)) });
}

async function loadPrivateSeed(passphrase) {
  const stored = await idbGet("admin");
  if (!stored) throw new Error("Import a private key first");
  const key = await deriveKey(passphrase, new Uint8Array(stored.salt));
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: new Uint8Array(stored.iv) },
    key,
    new Uint8Array(stored.cipher),
  );
  return pemToSeed(new TextDecoder().decode(plain));
}

async function nextSeq() {
  const { data } = await client.from("commands").select("seq").order("seq", { ascending: false }).limit(1);
  return data && data[0] ? Number(data[0].seq) + 1 : 1;
}

function setupCommandsUi() {
  if (!cfg.commandsEnabled) return;
  $("commandsTab").classList.remove("hidden");
  $("inboxTab").onclick = () => {
    $("chatPane").classList.remove("hidden");
    $("commandsPane").classList.add("hidden");
  };
  $("commandsTab").onclick = async () => {
    $("chatPane").classList.add("hidden");
    $("commandsPane").classList.remove("hidden");
    await loadCommands();
  };
  $("cmdType").onchange = () => {
    $("cmdPayload").value = JSON.stringify(COMMAND_TEMPLATES[$("cmdType").value] || {}, null, 2);
  };
  $("cmdType").onchange();
  $("importKeyBtn").onclick = async () => {
    $("cmdError").textContent = "";
    try {
      await savePrivateKey($("cmdPem").value, $("cmdPass").value);
      $("cmdPem").value = "";
      $("cmdStatus").textContent = "Private key stored locally in IndexedDB.";
    } catch (error) {
      $("cmdError").textContent = error.message;
    }
  };
  $("pushCmdBtn").onclick = pushCommand;
}

async function pushCommand() {
  $("cmdError").textContent = "";
  try {
    const seed = await loadPrivateSeed($("cmdPass").value);
    const pair = nacl.sign.keyPair.fromSeed(seed);
    const targetMode = $("cmdTargetMode").value;
    let target_type = "phone";
    let targets = [];
    if (targetMode === "all") target_type = "all";
    else if (targetMode === "list") {
      target_type = "list";
      targets = $("cmdTargets").value.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
    } else {
      targets = [$("cmdTargets").value.trim() || selected].filter(Boolean);
    }
    const now = new Date();
    const expires = new Date(now.getTime() + 24 * 3600 * 1000);
    const signedObj = {
      id: crypto.randomUUID(),
      seq: await nextSeq(),
      target_type,
      targets,
      type: $("cmdType").value,
      payload: JSON.parse($("cmdPayload").value || "{}"),
      undo: $("cmdUndo").value.trim() ? JSON.parse($("cmdUndo").value) : null,
      expires_at: expires.toISOString().replace(/\.\d{3}Z$/, "Z"),
      issued_at: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
    };
    const signed_payload = canonical(signedObj);
    const signature = nacl.sign.detached(new TextEncoder().encode(signed_payload), pair.secretKey);
    const row = {
      ...signedObj,
      signature: b64(signature),
      signed_payload,
      created_by: "inbox",
      status: "pending",
    };
    const { error } = await client.from("commands").insert(row);
    if (error) throw error;
    $("cmdStatus").textContent = "Command pushed.";
    await loadCommands();
  } catch (error) {
    $("cmdError").textContent = error.message;
  }
}

async function loadCommands() {
  const { data: commands } = await client.from("commands").select("*").order("seq", { ascending: false }).limit(50);
  const { data: results } = await client.from("command_results").select("*");
  const box = $("cmdResults");
  box.innerHTML = "";
  for (const command of commands || []) {
    const wrap = document.createElement("div");
    wrap.className = "cmd-row";
    const mine = (results || []).filter((r) => r.command_id === command.id);
    wrap.innerHTML = `<strong>#${command.seq} ${command.type}</strong> ${command.target_type} ${(command.targets || []).join(",")}<br>` +
      mine.map((r) => `${r.phone_id}: ${r.status} ${r.exit_code ?? ""} ${(r.output || "").slice(0, 120)}`).join("<br>");
    box.appendChild(wrap);
  }
}
