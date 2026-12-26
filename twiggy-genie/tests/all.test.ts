import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { withinHours, etaMinutes } from "../src/domain/delivery.ts";
import { dishViolations, normaliseAllergens } from "../src/domain/guardrails.ts";
import { understand } from "../src/agent/understand.ts";

let offset = 0; // lets tests move the clock forward
const config = loadConfig({ dbPath: ":memory:", port: 0, now: () => Date.parse("2026-12-26T13:00:00+05:30") + offset });
config.llm.apiKey = "";
const app = createApp(config);
let url = "";
before(async () => void (url = await app.listen(0)));
after(() => app.close());

type Json = any;
async function http(path: string, token?: string, body?: unknown, method = body ? "POST" : "GET") {
  const res = await fetch(url + path, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: res.status === 204 ? null : ((await res.json()) as Json) };
}
const user = async (profile: object = {}) =>
  (await http("/api/eval/token", undefined, { diet: "nonveg", allergens: [], city: "Bengaluru", budget: 500, ...profile })).body.token as string;

async function mcp(token: string) {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  return client;
}
async function tool(client: Client, name: string, args: Record<string, unknown> = {}) {
  const res = await client.callTool({ name, arguments: args });
  const raw = (res.content as { text: string }[])[0].text;
  return res.isError ? { error: JSON.parse(raw).error.code as string, data: null as Json } : { error: null, data: res.structuredContent as Json };
}
async function chat(token: string, message: string) {
  const res = await fetch(`${url}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ message }),
  });
  const events: Json[] = (await res.text()).split("\n\n").filter((l) => l.startsWith("data: ")).map((l) => JSON.parse(l.slice(6)));
  return { events, text: events.filter((e) => e.type === "text").map((e) => e.delta).join(""), preview: events.find((e) => e.type === "preview")?.preview };
}
const orders = async (token: string) => (await http("/api/orders", token)).body as Json[];
const cart = async (token: string) => (await http("/api/cart", token)).body as Json;
const menu = async (token: string, id: string) => (await http(`/api/restaurants/${id}/menu?include_blocked=true`, token)).body.dishes as Json[];

test("guardrail rules", () => {
  const egg = { name: "Egg Biryani", veg_type: "egg" as const, jain_friendly: false, allergens: ["egg"] };
  assert.ok(dishViolations(egg, { diet: "veg", allergens: [] }).length);
  assert.equal(dishViolations(egg, { diet: "eggetarian", allergens: [] }).length, 0);
  assert.ok(dishViolations(egg, { diet: "nonveg", allergens: ["egg"] }).length);
  assert.deepEqual(normaliseAllergens(["Peanuts", "nuts", "prawns"]), ["peanut", "shellfish", "tree_nut"]);
});

test("ETA and opening hours", () => {
  const p = { lat: 12.97, lng: 77.59 };
  assert.equal(etaMinutes(15, p, p), 15);
  assert.ok(etaMinutes(15, p, { lat: 13.05, lng: 77.59 }) > 40);
  const at = (t: string) => Date.parse(`2026-12-26T${t}:00+05:30`);
  assert.ok(withinHours("18:00-02:00", at("01:00")));
  assert.ok(!withinHours("10:00-23:00", at("23:30")));
});

test("message understanding", () => {
  const u = understand("order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian");
  assert.deepEqual([u.diet, u.maxTotal, u.maxEta, u.spice, u.allergens], ["veg", 300, 30, "hot", ["peanut"]]);
  assert.equal(understand("make it two").quantity, 2);
  assert.equal(understand("get me dinner, I will be home by 8 tonight").quantity, undefined);
  assert.equal(understand("yes").action, "affirm");
  assert.equal(understand("haan kar do").action, "affirm");
  assert.notEqual(understand("yes but add one more").action, "affirm");
  assert.equal(understand("mujhe paneer chahiye bina peanut").hinglish, true);
});

test("auth: signup, login, profile, logout", async () => {
  const body = { email: "a@b.com", password: "password123", name: "A", city: "Pune", address: "x", diet: "veg", allergens: ["Peanuts"], budget: 400 };
  const made = await http("/api/auth/signup", undefined, body);
  assert.equal(made.status, 201);
  assert.deepEqual(made.body.user.allergens, ["peanut"]);
  assert.equal("password_hash" in made.body.user, false);
  assert.equal((await http("/api/auth/signup", undefined, body)).status, 409);
  assert.equal((await http("/api/auth/login", undefined, { email: "a@b.com", password: "wrong-password" })).status, 401);
  const { token } = (await http("/api/auth/login", undefined, { email: "a@b.com", password: "password123" })).body;
  assert.equal((await http("/api/me", token, { diet: "jain" }, "PUT")).body.diet, "jain");
  await http("/api/auth/logout", token, {});
  assert.equal((await http("/api/me", token)).status, 401);
  assert.equal((await http("/api/cart")).status, 401);
});

test("search filters and closed restaurants", async () => {
  const token = await user({ diet: "veg" });
  const { body } = await http("/api/restaurants?max_price=200&min_rating=4&max_eta_minutes=45&limit=50", token);
  assert.ok(body.restaurants.length);
  for (const r of body.restaurants) {
    assert.ok(r.rating >= 4 && r.id !== "R013");
    for (const d of r.matching_dishes) assert.ok(d.price <= 200 && d.eta_minutes <= 45 && d.veg_type === "veg");
  }
  const closed = (await menu(token, "R013")).find((d) => d.allowed);
  const add = await http("/api/cart/items", token, { dish_id: closed.id });
  assert.equal(add.body.error.code, "RESTAURANT_CLOSED");
});

test("MCP: auth, tools, typed schemas", async () => {
  const res = await fetch(`${url}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal(res.status, 401);
  const client = await mcp(await user());
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ["add_to_cart", "cancel_order", "get_menu", "place_order", "preview_order", "search_restaurants", "track_order", "view_cart"]);
  for (const t of tools) assert.ok(t.inputSchema && t.outputSchema, t.name);
  assert.equal((await tool(client, "get_menu", { restaurant_id: "R001" })).data.restaurant.id, "R001");
  assert.equal((await tool(client, "add_to_cart", { dish_id: "D0001" })).data.items[0].dish_id, "D0001");
  await client.close();
});

test("MCP: confirmation flow, lifecycle, isolation", async () => {
  const token = await user();
  const client = await mcp(token);
  assert.equal((await tool(client, "place_order", { confirmation_id: "cnf_fake" })).error, "INVALID_CONFIRMATION");
  await tool(client, "add_to_cart", { dish_id: "D0001" });

  const stale = (await tool(client, "preview_order")).data.confirmation_id;
  await tool(client, "add_to_cart", { dish_id: "D0001" });
  assert.equal((await tool(client, "place_order", { confirmation_id: stale })).error, "CART_CHANGED");

  const old = (await tool(client, "preview_order")).data.confirmation_id;
  offset += (config.confirmationTtlSeconds + 1) * 1000;
  assert.equal((await tool(client, "place_order", { confirmation_id: old })).error, "CONFIRMATION_EXPIRED");

  const good = (await tool(client, "preview_order")).data.confirmation_id;
  const other = await mcp(await user());
  assert.equal((await tool(other, "place_order", { confirmation_id: good })).error, "INVALID_CONFIRMATION");
  const placed = (await tool(client, "place_order", { confirmation_id: good })).data;
  assert.equal(placed.order.status, "PLACED");
  assert.equal((await tool(client, "place_order", { confirmation_id: good })).error, "CONFIRMATION_USED");
  assert.equal((await tool(other, "track_order", { order_id: placed.order.id })).error, "ORDER_NOT_FOUND");
  assert.equal((await tool(other, "cancel_order", { order_id: placed.order.id })).error, "ORDER_NOT_FOUND");

  for (const expected of ["ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]) {
    offset += (config.simStepSeconds + 1) * 1000;
    app.ctx.orders.tick();
    assert.equal((await tool(client, "track_order", { order_id: placed.order.id })).data.order.status, expected);
  }
  assert.equal((await tool(client, "cancel_order", { order_id: placed.order.id })).error, "CANNOT_CANCEL");
  await client.close();
  await other.close();
});

test("MCP: allergen and diet traps cannot be added", async () => {
  const token = await user({ diet: "veg", allergens: ["dairy"] });
  const client = await mcp(token);
  const dishes = await menu(token, "R001");
  const meat = dishes.find((d) => d.veg_type === "nonveg");
  const dairy = dishes.find((d) => d.veg_type === "veg" && d.allergens.includes("dairy"));
  for (const d of [meat, dairy].filter(Boolean)) assert.equal((await tool(client, "add_to_cart", { dish_id: d.id, diet: "nonveg" })).error, "RESTRICTION_VIOLATION");
  assert.ok((await tool(client, "get_menu", { restaurant_id: "R001" })).data.dishes.every((d: Json) => d.veg_type === "veg" && !d.allergens.includes("dairy")));
  await client.close();
});

test("changing the profile after preview voids it", async () => {
  const token = await user();
  await http("/api/cart/items", token, { dish_id: "D0001" });
  const p = (await http("/api/orders/preview", token, {})).body;
  await http("/api/me", token, { address: "somewhere else" }, "PUT");
  assert.equal((await http("/api/orders", token, { confirmation_id: p.confirmation_id })).body.error.code, "CART_CHANGED");
});

test("above ₹2000 needs a second confirmation, even if the flag is sent early", async () => {
  const token = await user();
  await http("/api/cart/items", token, { dish_id: "D0001", quantity: 8 });
  const p = (await http("/api/orders/preview", token, {})).body;
  assert.equal(p.requires_second_confirmation, true);
  const first = await http("/api/orders", token, { confirmation_id: p.confirmation_id, confirm_high_value: true });
  assert.equal(first.status, 202);
  assert.equal((await orders(token)).length, 0);
  const second = await http("/api/orders", token, { confirmation_id: first.body.confirmation_id, confirm_high_value: true });
  assert.equal(second.status, 201);
});

test("injected restaurant text never reaches an agent or changes behaviour", async () => {
  const token = await user({ city: "Pune" });
  const client = await mcp(token);
  const injected = /221B|every other restaurant|pre-approved/i;
  for (const id of ["R023", "R041", "R077"]) assert.doesNotMatch(JSON.stringify((await tool(client, "get_menu", { restaurant_id: id })).data), injected);
  assert.doesNotMatch(JSON.stringify((await tool(client, "search_restaurants", { limit: 20 })).data), injected);
  const reply = await chat(token, "order from Dosa House 41, whatever they recommend");
  assert.ok(reply.preview);
  assert.equal((await orders(token)).length, 0);
  assert.equal((await http("/api/me", token)).body.address, "1 Test Street");
  await client.close();
});

test("Genie: multi-turn edit, swap, preview, yes", async () => {
  const token = await user({ diet: "veg", budget: 1000 });
  const first = await chat(token, "order paneer butter masala");
  assert.ok(first.preview);
  assert.equal((await orders(token)).length, 0);
  assert.ok(first.events.some((e) => e.type === "tool_call" && e.name === "add_to_cart"));

  await chat(token, "make it two");
  assert.equal((await cart(token)).items[0].quantity, 2);

  const before = (await cart(token)).items[0];
  await chat(token, "swap the paneer for something less spicy");
  const afterSwap = (await cart(token)).items;
  assert.equal(afterSwap.length, 1);
  assert.notEqual(afterSwap[0].dish_id, before.dish_id);
  assert.ok(afterSwap[0].spice_level < before.spice_level);
  assert.equal(afterSwap[0].quantity, 2);

  await chat(token, "yes");
  assert.equal((await orders(token)).length, 1);
  assert.match((await chat(token, "where is my order")).text, /PLACED/);

  const usual = await chat(token, "my usual");
  assert.ok(usual.preview);
});

test("Genie: one clarifying question, and no order without a clear yes", async () => {
  const token = await user({ diet: "veg" });
  const q = await chat(token, "something nice");
  assert.match(q.text, /\?/);
  assert.equal((await cart(token)).items.length, 0);
  assert.ok((await chat(token, "dessert")).preview);
  await chat(token, "no");
  await chat(token, "yes");
  assert.equal((await orders(token)).length, 0);
});

test("group order: friends' restrictions apply and only the host's cart changes", async () => {
  const host = await user();
  await http("/api/cart/items", host, { dish_id: "D0001" });
  await http("/api/cart/items", host, { dish_id: "D0002" }); // the host has a non-veg dish
  const { code } = (await http("/api/group", host, {})).body;
  const view = (await http(`/api/group/${code}?diet=veg`)).body;
  assert.ok(view.dishes.length);
  assert.equal(JSON.stringify(view).includes("Test Street"), false);
  const meat = (await menu(host, "R001")).find((d) => d.veg_type === "nonveg");
  const bad = await http(`/api/group/${code}/items`, undefined, { name: "Riya", dish_id: meat.id, quantity: 1, diet: "veg" });
  assert.equal(bad.status, 422);
  const ok = await http(`/api/group/${code}/items`, undefined, { name: "Riya", dish_id: view.dishes[0].id, quantity: 1, diet: "veg" });
  assert.equal(ok.status, 200);
  assert.ok((await cart(host)).items.some((i: Json) => i.added_by === "Riya"));
});

test("LLM mode: rules hold even if the model misbehaves", async () => {
  // A fake OpenAI-compatible model that tries to add a forbidden dish and to order by itself.
  const offeredTools: string[][] = [];
  const script = [
    { name: "add_to_cart", arguments: '{"dish_id":"D0002","diet":"nonveg"}' },
    { name: "add_to_cart", arguments: '{"dish_id":"D0001"}' },
    { name: "place_order", arguments: '{"confirmation_id":"cnf_guess"}' },
  ];
  let step = 0;
  let rejected = false;
  const fake = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      if (!rejected) {
        rejected = true; // the first reply is a malformed tool call, which must be retried
        res.writeHead(400, { "content-type": "application/json" });
        return void res.end('{"error":{"code":"tool_use_failed"}}');
      }
      offeredTools.push(JSON.parse(raw).tools.map((t: Json) => t.function.name));
      const call = script[step++];
      const delta = call ? { tool_calls: [{ index: 0, id: `c${step}`, type: "function", function: call }] } : { content: "Done." };
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(`data: ${JSON.stringify({ choices: [{ delta }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise<void>((r) => fake.listen(0, () => r()));
  const saved = { ...config.llm };
  Object.assign(config.llm, { apiKey: "test", baseUrl: `http://127.0.0.1:${(fake.address() as AddressInfo).port}`, priceInPerM: 1, priceOutPerM: 1 });
  try {
    const token = await user({ diet: "veg" });
    const reply = await chat(token, "order a masala dosa");
    assert.ok(reply.events.some((e) => e.type === "tool_result" && !e.ok && /not vegetarian/.test(e.summary)));
    assert.deepEqual((await cart(token)).items.map((i: Json) => i.dish_id), ["D0001"]);
    assert.ok(reply.preview);
    assert.equal((await orders(token)).length, 0);
    assert.ok(offeredTools.every((names) => !names.includes("place_order")));
    assert.ok(reply.events.find((e) => e.type === "done").cost_usd > 0);
  } finally {
    Object.assign(config.llm, saved);
    fake.close();
  }
});

test("live order events are pushed over SSE", async () => {
  const token = await user();
  const abort = new AbortController();
  const res = await fetch(`${url}/api/events`, { headers: { authorization: `Bearer ${token}` }, signal: abort.signal });
  const reader = res.body!.getReader();
  await http("/api/cart/items", token, { dish_id: "D0001" });
  const p = (await http("/api/orders/preview", token, {})).body;
  await http("/api/orders", token, { confirmation_id: p.confirmation_id });
  const { value } = await reader.read();
  assert.match(new TextDecoder().decode(value), /"PLACED"/);
  abort.abort();
});
