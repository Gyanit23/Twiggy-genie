// All server text is inserted with textContent, never innerHTML.
const $ = (id) => document.getElementById(id);
const el = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
};

let token = localStorage.getItem("token");
let signingUp = false;
let events;

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  if (res.status === 204) return null;
  const data = await res.json();
  if (!res.ok) {
    if (res.status === 401 && token) signOut();
    throw new Error(data.error?.message ?? "Request failed");
  }
  return data;
}

/** Reads a server-sent-event response; fetch is used so the token stays out of the URL. */
async function readEvents(res, onEvent) {
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += value;
    const parts = buffer.split("\n\n");
    buffer = parts.pop();
    for (const part of parts) if (part.startsWith("data: ")) onEvent(JSON.parse(part.slice(6)));
  }
}

// ---- auth and profile ----
async function fillProfileFields(container, user) {
  container.replaceChildren($("profile-template").content.cloneNode(true));
  const city = container.querySelector("[name=city]");
  for (const c of await api("/api/cities")) city.append(el("option", c));
  if (user) for (const key of ["name", "city", "address", "diet", "allergens", "budget"])
    container.querySelector(`[name=${key}]`).value = key === "allergens" ? user.allergens.join(", ") : user[key];
}

const readProfile = (form) => ({
  name: form.elements.namedItem("name").value,
  city: form.elements.city.value,
  address: form.elements.address.value,
  diet: form.elements.diet.value,
  allergens: form.elements.allergens.value.split(",").map((s) => s.trim()).filter(Boolean),
  budget: Number(form.elements.budget.value),
});

$("toggle-auth").onclick = async () => {
  signingUp = !signingUp;
  $("auth-title").textContent = signingUp ? "Sign up" : "Log in";
  $("toggle-auth").textContent = signingUp ? "Have an account? Log in" : "New here? Sign up";
  $("signup-fields").hidden = !signingUp;
  if (signingUp) await fillProfileFields($("signup-fields"));
  else $("signup-fields").replaceChildren();
};

$("auth-form").onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  const body = { email: f.email.value, password: f.password.value };
  if (signingUp) Object.assign(body, readProfile(e.target));
  try {
    const data = await api(signingUp ? "/api/auth/signup" : "/api/auth/login", { method: "POST", body });
    token = data.token;
    localStorage.setItem("token", token);
    $("auth-error").textContent = "";
    await start();
  } catch (err) {
    $("auth-error").textContent = err.message;
  }
};

$("btn-profile").onclick = async () => {
  await fillProfileFields($("profile-fields"), await api("/api/me"));
  $("profile").hidden = false;
};
$("profile-close").onclick = () => ($("profile").hidden = true);
$("profile-form").onsubmit = async (e) => {
  e.preventDefault();
  try {
    await api("/api/me", { method: "PUT", body: readProfile(e.target) });
    $("profile").hidden = true;
  } catch (err) {
    $("profile-error").textContent = err.message;
  }
};

function signOut() {
  token = null;
  localStorage.removeItem("token");
  events?.abort();
  location.reload();
}
$("btn-logout").onclick = async () => {
  await api("/api/auth/logout", { method: "POST" }).catch(() => {});
  signOut();
};
$("btn-token").onclick = async () => {
  await navigator.clipboard.writeText(token);
  say("Token copied. Use it as the Bearer token for the /mcp endpoint. Keep it private.");
};
$("btn-reset").onclick = async () => {
  await api("/api/chat/reset", { method: "POST" });
  $("messages").replaceChildren();
};

// ---- chat ----
function bubble(className, text) {
  const node = el("div", text, `msg ${className}`);
  $("messages").append(node);
  node.scrollIntoView({ block: "end" });
  return node;
}
const say = (text) => bubble("bot", text);

function renderCart(cart) {
  const box = $("cart");
  if (!cart.items.length) return void (box.textContent = "Empty");
  box.replaceChildren(el("p", cart.restaurant.name, "bold"));
  for (const i of cart.items) box.append(el("p", `${i.quantity} × ${i.name} — ₹${i.line_total}${i.added_by ? ` (${i.added_by})` : ""}`));
  box.append(el("p", `Total ₹${cart.total} · ~${cart.eta_minutes} min`, "bold"));
  for (const w of cart.warnings) box.append(el("p", w, "warn"));
}

const orders = new Map();
function renderOrder(order, announce) {
  const before = orders.get(order.id)?.status;
  orders.set(order.id, order);
  $("orders").replaceChildren(...[...orders.values()]
    .sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 5)
    .map((o) => {
      const row = el("div", undefined, "order");
      row.append(el("p", `${o.restaurant_name} · ₹${o.total}`, "bold"), el("p", o.status.replaceAll("_", " "), `status ${o.status}`));
      return row;
    }));
  if (announce && before !== order.status) say(`📦 ${order.restaurant_name}: ${order.status.replaceAll("_", " ")}`);
}

async function send(message) {
  bubble("user", message);
  const traces = new Map();
  let reply;
  const res = await fetch("/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ message }),
  });
  if (!res.ok) return void say((await res.json()).error.message);
  await readEvents(res, (e) => {
    if (e.type === "tool_call") {
      const node = el("details", undefined, "tool");
      node.append(el("summary", `🔧 ${e.name} …`), el("code", JSON.stringify(e.args)));
      $("messages").append(node);
      traces.set(e.id, node);
    } else if (e.type === "tool_result") {
      traces.get(e.id).firstChild.textContent = `${e.ok ? "✓" : "✗"} ${e.name} — ${e.summary} (${e.ms} ms)`;
    } else if (e.type === "text") {
      reply ??= say("");
      reply.textContent += e.delta;
      reply.scrollIntoView({ block: "end" });
    } else if (e.type === "cart") renderCart(e.cart);
    else if (e.type === "order") renderOrder(e.order, false);
    else if (e.type === "error") bubble("bot error", e.message);
  });
  if (reply && $("speak").checked) {
    speechSynthesis.cancel();
    speechSynthesis.speak(Object.assign(new SpeechSynthesisUtterance(reply.textContent.replace(/[•⚠₹]/g, " ")), { lang: "en-IN" }));
  }
}

$("chat-form").onsubmit = async (e) => {
  e.preventDefault();
  const input = $("chat-input");
  const message = input.value.trim();
  if (!message) return;
  input.value = "";
  const button = e.target.querySelector(".primary");
  button.disabled = true;
  await send(message).catch(() => say("Network problem. Please try again."));
  button.disabled = false;
  input.focus();
};

// ---- voice (Chrome and Edge) ----
const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition;
if (!Recognition) $("mic").hidden = true;
else $("mic").onclick = () => {
  const rec = new Recognition();
  rec.lang = $("hindi").checked ? "hi-IN" : "en-IN";
  rec.onresult = (e) => {
    $("chat-input").value = e.results[0][0].transcript;
    $("chat-form").requestSubmit();
  };
  rec.onstart = () => $("mic").classList.add("live");
  rec.onend = () => $("mic").classList.remove("live");
  rec.start();
};

// ---- group order ----
$("btn-group").onclick = async () => {
  try {
    const { code } = await api("/api/group", { method: "POST" });
    const link = el("a", "Share this link with friends");
    link.href = `${location.origin}/group.html#${code}`;
    link.target = "_blank";
    $("group-link").replaceChildren(link);
  } catch (err) {
    $("group-link").textContent = err.message;
  }
};

// ---- live tracking ----
async function watchOrders() {
  events = new AbortController();
  while (!events.signal.aborted) {
    try {
      const res = await fetch("/api/events", { headers: { authorization: `Bearer ${token}` }, signal: events.signal });
      if (!res.ok) return;
      await readEvents(res, (e) => renderOrder(e.order, true));
    } catch { /* reconnect below */ }
    await new Promise((r) => setTimeout(r, 2000));
  }
}

async function start() {
  if (!token) return;
  try {
    await api("/api/me");
  } catch {
    return;
  }
  $("auth").hidden = true;
  $("app").hidden = false;
  $("nav").hidden = false;
  renderCart(await api("/api/cart"));
  for (const order of (await api("/api/orders")).reverse()) renderOrder(order, false);
  say((await api("/api/chat/suggestion")).text);
  watchOrders();
  // Friends' additions appear without a reload.
  setInterval(async () => token && renderCart(await api("/api/cart")), 5000);
}
start();
