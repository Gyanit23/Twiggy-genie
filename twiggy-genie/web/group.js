const $ = (id) => document.getElementById(id);
const code = location.hash.slice(1);
const allergens = () => $("allergens").value.split(",").map((s) => s.trim()).filter(Boolean);
const option = (value, text) => Object.assign(document.createElement("option"), { value, textContent: text });

function render(data) {
  $("title").textContent = `${data.host}'s order from ${data.restaurant}`;
  const chosen = $("dish").value;
  $("dish").replaceChildren(...data.dishes.map((d) => option(d.id, `${d.name} — ₹${d.price}`)));
  if (data.dishes.some((d) => d.id === chosen)) $("dish").value = chosen;
  $("items").replaceChildren(...data.items.map((i) =>
    Object.assign(document.createElement("p"), { textContent: `${i.quantity} × ${i.name} (${i.added_by})` })));
}

async function request(url, options) {
  const res = await fetch(url, options);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error.message);
  return data;
}

async function load() {
  const query = new URLSearchParams({ diet: $("diet").value, allergens: allergens().join(",") });
  try {
    render(await request(`/api/group/${encodeURIComponent(code)}?${query}`));
    $("error").textContent = "";
  } catch (err) {
    $("error").textContent = err.message;
  }
}

$("diet").onchange = load;
$("allergens").onchange = load;
$("form").onsubmit = async (e) => {
  e.preventDefault();
  try {
    render(await request(`/api/group/${encodeURIComponent(code)}/items`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: $("name").value, dish_id: $("dish").value, quantity: Number($("quantity").value), diet: $("diet").value, allergens: allergens() }),
    }));
    $("error").textContent = "";
  } catch (err) {
    $("error").textContent = err.message;
  }
};
load();
