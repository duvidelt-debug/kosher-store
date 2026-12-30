const cfg = window.KOSHER_INBOX_CONFIG;
const client = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey);
let selected = null;
let recorder = null;
let chunks = [];

const $ = (id) => document.getElementById(id);

$("loginBtn").onclick = async () => {
  $("loginError").textContent = "";
  const { error } = await client.auth.signInWithPassword({
    email: $("email").value.trim(),
    password: $("password").value,
  });
  if (error) $("loginError").textContent = error.message;
  else showApp();
};

$("logoutBtn").onclick = async () => {
  await client.auth.signOut();
  location.reload();
};

async function showApp() {
  $("login").classList.add("hidden");
  $("app").classList.remove("hidden");
  if (typeof setupCommandsUi === "function") setupCommandsUi();
  await loadPhones();
  client.channel("inbox").on("postgres_changes", { event: "*", schema: "public", table: "messages" }, () => {
    loadPhones();
    if (selected) loadThread(selected);
  }).subscribe();
}

async function loadPhones() {
  const { data: phones } = await client.from("phones").select("*").order("id");
  const { data: messages } = await client.from("messages").select("*").order("created_at", { ascending: false });
  const list = $("phoneList");
  list.innerHTML = "";
  for (const phone of phones || []) {
    const last = (messages || []).find((m) => m.phone_id === phone.id);
    const unread = (messages || []).filter((m) => m.phone_id === phone.id && m.sender === "phone" && !m.read_at).length;
    const row = document.createElement("div");
    row.className = "phone" + (selected === phone.id ? " active" : "");
    row.innerHTML = `<strong>Phone ID ${phone.id}</strong> ${unread ? "(" + unread + ")" : ""}<small>${phone.serial || "no serial"} · ${last ? (last.body || last.media_type || "") : "no messages"}</small>`;
    row.onclick = () => {
      selected = phone.id;
      $("serialEdit").value = phone.serial || "";
      $("labelEdit").value = phone.label || "";
      $("threadHead").textContent = `Phone ID ${phone.id}`;
      loadPhones();
      loadThread(phone.id);
    };
    list.appendChild(row);
  }
}

async function loadThread(phoneId) {
  const { data } = await client.from("messages").select("*").eq("phone_id", phoneId).order("created_at");
  const thread = $("thread");
  thread.innerHTML = "";
  for (const msg of data || []) {
    const bubble = document.createElement("div");
    bubble.className = "bubble " + msg.sender;
    const time = new Date(msg.created_at).toLocaleString();
    bubble.innerHTML = `<div>${msg.body || ""}</div><small>${time}</small>`;
    if (msg.media_path) {
      const { data: signed } = await client.storage.from("support-media").createSignedUrl(msg.media_path, 1800);
      if (signed?.signedUrl && msg.media_type === "image") {
        const img = document.createElement("img");
        img.src = signed.signedUrl;
        bubble.appendChild(img);
      } else if (signed?.signedUrl) {
        const audio = document.createElement("audio");
        audio.controls = true;
        audio.src = signed.signedUrl;
        bubble.appendChild(audio);
      }
    }
    thread.appendChild(bubble);
    if (msg.sender === "phone" && !msg.read_at) {
      await client.from("messages").update({ read_at: new Date().toISOString() }).eq("id", msg.id);
    }
  }
  thread.scrollTop = thread.scrollHeight;
}

async function sendAdmin(body, mediaPath, mediaType) {
  if (!selected) return;
  await client.from("messages").insert({
    phone_id: selected,
    sender: "admin",
    body: body || null,
    media_path: mediaPath || null,
    media_type: mediaType || null,
  });
  $("replyText").value = "";
  await loadThread(selected);
  await loadPhones();
}

$("sendBtn").onclick = () => sendAdmin($("replyText").value.trim());
$("imageBtn").onclick = () => $("imagePick").click();
$("imagePick").onchange = async () => {
  const file = $("imagePick").files[0];
  if (!file || !selected) return;
  const path = `${selected}/${crypto.randomUUID()}.jpg`;
  await client.storage.from("support-media").upload(path, file, { contentType: file.type || "image/jpeg" });
  await sendAdmin("", path, "image");
};

$("voiceBtn").onclick = async () => {
  if (!recorder) {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    recorder = new MediaRecorder(stream);
    chunks = [];
    recorder.ondataavailable = (e) => chunks.push(e.data);
    recorder.onstop = async () => {
      const blob = new Blob(chunks, { type: "audio/webm" });
      const path = `${selected}/${crypto.randomUUID()}.webm`;
      await client.storage.from("support-media").upload(path, blob, { contentType: "audio/webm" });
      await sendAdmin("", path, "audio");
      recorder = null;
      $("voiceBtn").textContent = "Voice";
    };
    recorder.start();
    $("voiceBtn").textContent = "Stop";
  } else {
    recorder.stop();
  }
};

$("savePhoneBtn").onclick = async () => {
  if (!selected) return;
  const session = await client.auth.getSession();
  await fetch(`${cfg.supabaseUrl}/functions/v1/admin-reassign`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${session.data.session.access_token}`,
      apikey: cfg.supabaseAnonKey,
    },
    body: JSON.stringify({
      phone_id: selected,
      serial: $("serialEdit").value.trim(),
      label: $("labelEdit").value.trim(),
    }),
  });
  await loadPhones();
};

client.auth.getSession().then(({ data }) => {
  if (data.session) showApp();
});
