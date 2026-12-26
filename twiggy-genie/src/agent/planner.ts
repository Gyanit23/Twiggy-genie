// Offline agent: no model, no API key. It only uses the MCP tools.
import { inCategory } from "../domain/categories.ts";
import { words } from "../services/catalog.ts";
import type { Cart, CartLine } from "../services/cart.ts";
import type { Utterance } from "./understand.ts";
import type { Turn } from "./types.ts";

interface Found {
  restaurants: { id: string; name: string; matching_dishes: Dish[] }[];
  excluded_by_restrictions: number;
}
interface Dish {
  id: string; name: string; price: number; rating: number; eta_minutes: number; spice_level: number;
}
interface Menu {
  restaurant: { id: string; name: string; is_open: boolean; deliverable: boolean };
  dishes: Dish[];
}

const list = (turn: Turn, found: Found, n = 3) =>
  found.restaurants.slice(0, n)
    .map((r) => `• ${r.matching_dishes[0].name} — ₹${r.matching_dishes[0].price}, ${r.name}, ~${r.matching_dishes[0].eta_minutes} min`)
    .join("\n");

const matchLine = (cart: Cart, terms: string[]): CartLine | undefined =>
  terms.length ? cart.items.find((i) => terms.some((w) => words(i.name).includes(w))) : undefined;

export async function plan(turn: Turn, u: Utterance): Promise<void> {
  const cartResult = await (u.action === "order" || u.action === "greet" ? null : turn.call<Cart>("view_cart"));
  const cart = cartResult?.ok ? cartResult.data : null;

  if (u.action === "show_cart") {
    turn.say(cart?.items.length
      ? cart.items.map((i) => `• ${i.quantity} × ${i.name} — ₹${i.line_total}`).join("\n") + `\nTotal ₹${cart.total}`
      : turn.t("Your cart is empty.", "Aapka cart khali hai."));
    return;
  }

  if (u.action === "set_quantity" || u.action === "remove" || u.action === "swap") {
    if (!cart?.items.length) {
      turn.session.askedClarification = true;
      turn.say(turn.t("Your cart is empty. Which dish would you like, and how many?", "Cart abhi khali hai. Kaunsi dish chahiye, aur kitni?"));
      return;
    }
    // When swapping "the paneer for something less spicy", the words before "for" name the old dish.
    const line = matchLine(cart, u.dishTerms) ?? (cart.items.length === 1 ? cart.items[0] : undefined);
    if (!line) {
      turn.say(turn.t("Which one? ", "Kaunsa wala? ") + cart.items.map((i) => i.name).join(" / "));
      return;
    }
    if (u.action === "swap") return swap(turn, u, cart, line);
    const quantity = u.action === "remove" ? 0 : u.quantity!;
    const res = await turn.call<Cart>("add_to_cart", { dish_id: line.dish_id, quantity, mode: "set" });
    turn.say(res.ok
      ? quantity === 0 ? turn.t(`Removed ${line.name}.`, `${line.name} hata diya.`) : turn.t(`${line.name} is now × ${quantity}.`, `${line.name} ab × ${quantity} hai.`)
      : res.message);
    return;
  }

  await order(turn, u, u.action === "add" ? cart : null);
}

async function swap(turn: Turn, u: Utterance, cart: Cart, line: CartLine): Promise<void> {
  const menu = await turn.call<Menu>("get_menu", { restaurant_id: cart.restaurant!.id });
  if (!menu.ok) return turn.say(menu.message);
  const dessert = inCategory(line.name, "dessert");
  const after = turn.text.toLowerCase().split(/\b(?:for|with|to|se)\b/)[1] ?? "";
  const wanted = words(after).filter((w) => u.dishTerms.includes(w) && !words(line.name).includes(w));
  const options = menu.data.dishes
    .filter((d) => d.id !== line.dish_id && inCategory(d.name, dessert ? "dessert" : "main"))
    .filter((d) => (u.spice === "mild" ? d.spice_level < line.spice_level : u.spice === "hot" ? d.spice_level > line.spice_level : true))
    .filter((d) => wanted.every((w) => words(d.name).includes(w)))
    .sort((a, b) => b.rating - a.rating || Math.abs(a.price - line.price) - Math.abs(b.price - line.price));
  if (!options.length) return turn.say(turn.t(`I found nothing on this menu to replace ${line.name} that fits.`, `${line.name} ke badle is menu mein kuch fit nahi hua.`));
  await turn.call("add_to_cart", { dish_id: line.dish_id, quantity: 0, mode: "set" });
  for (const pick of options.slice(0, 5)) {
    const res = await turn.call<Cart>("add_to_cart", { dish_id: pick.id, quantity: line.quantity });
    if (res.ok) return turn.say(turn.t(`Swapped ${line.name} for ${pick.name} (spice ${pick.spice_level}/5).`, `${line.name} ki jagah ${pick.name} rakh diya (spice ${pick.spice_level}/5).`));
  }
  await turn.call("add_to_cart", { dish_id: line.dish_id, quantity: line.quantity });
  turn.say(turn.t(`Nothing fits your limits, so I kept ${line.name}.`, `Limit mein kuch nahi mila, ${line.name} hi rakha hai.`));
}

async function order(turn: Turn, u: Utterance, addTo: Cart | null): Promise<void> {
  const quantity = u.quantity ?? 1;
  const perDish = u.maxTotal ? Math.floor((u.maxTotal - (addTo?.total ?? 0)) / quantity) : undefined;

  if (u.restaurant) return fromRestaurant(turn, u, quantity);
  if (addTo?.restaurant) {
    const menu = await turn.call<Menu>("get_menu", { restaurant_id: addTo.restaurant.id });
    if (!menu.ok) return turn.say(menu.message);
    const pick = menu.data.dishes
      .filter((d) => u.dishTerms.every((w) => words(d.name).includes(w)) && (!u.category || inCategory(d.name, u.category)))
      .filter((d) => !perDish || d.price <= perDish)
      .sort((a, b) => b.rating - a.rating || a.price - b.price)[0];
    if (!pick) return turn.say(turn.t(`${addTo.restaurant.name} has nothing like that which fits your rules.`, `${addTo.restaurant.name} mein aisa kuch nahi jo aapke rules mein fit ho.`));
    const res = await turn.call("add_to_cart", { dish_id: pick.id, quantity });
    return turn.say(res.ok ? turn.t(`Added ${quantity} × ${pick.name}.`, `${quantity} × ${pick.name} add kar diya.`) : res.message);
  }

  const mains = !u.dishTerms.length && !u.category;
  const base = {
    query: u.dishTerms.join(" ") || undefined,
    category: u.category ?? (mains ? "main" : undefined),
    cuisine: u.cuisine && u.cuisine !== "biryani" ? u.cuisine : undefined,
    limit: 20,
  };
  const found = await turn.call<Found>("search_restaurants", {
    ...base,
    max_price: perDish,
    spice_min: u.spice === "hot" ? 3 : undefined,
    spice_max: u.spice === "mild" ? 2 : undefined,
  });
  if (!found.ok) return turn.say(found.message);
  const what = u.dishTerms.join(" ") || u.category || turn.t("that", "wo");

  if (found.data.restaurants.length) {
    // Prefer picks within the default budget when the user set no limit of their own.
    const all = found.data.restaurants.flatMap((r) => r.matching_dishes.map((d) => ({ r, d })));
    const cheapEnough = all.filter((x) => u.maxTotal || x.d.price * quantity <= turn.user.budget);
    const ranked = (cheapEnough.length ? cheapEnough : all)
      .sort((a, b) => b.d.rating - a.d.rating || a.d.eta_minutes - b.d.eta_minutes || a.d.price - b.d.price);
    for (const { r, d } of ranked.slice(0, 5)) {
      const res = await turn.call<Cart>("add_to_cart", { dish_id: d.id, quantity, replace_cart: true });
      if (res.ok)
        return turn.say(turn.t(
          `I picked ${quantity} × ${d.name} from ${r.name} (rated ${d.rating}, about ${res.data.eta_minutes} min).`,
          `Maine ${r.name} se ${quantity} × ${d.name} chuna hai (rating ${d.rating}, lagbhag ${res.data.eta_minutes} min).`,
        ));
      if (res.code !== "OVER_LIMIT" && res.code !== "TOO_SLOW") return turn.say(res.message);
    }
  }

  // Nothing fits: say why and offer alternatives without touching the cart.
  const restricted = found.data.excluded_by_restrictions > 0;
  const anywhere = restricted ? undefined : await turn.call<Found>("search_restaurants", { ...base, limit: 3 });
  const unavailable = !!anywhere?.ok && !anywhere.data.restaurants.length;
  const fallback = { category: u.category === "dessert" ? "dessert" : "main", max_price: perDish, limit: 3 };
  // Stay close to the request: another paneer dish for paneer, and so on.
  const ingredient = u.dishTerms.find((w) => ["paneer", "chicken", "egg", "prawn", "fish", "rice", "dosa"].includes(w));
  let relaxed = anywhere ?? (await turn.call<Found>("search_restaurants", fallback));
  if (unavailable) {
    relaxed = await turn.call<Found>("search_restaurants", ingredient ? { query: ingredient, limit: 3 } : fallback);
    if (ingredient && relaxed.ok && !relaxed.data.restaurants.length) relaxed = await turn.call<Found>("search_restaurants", fallback);
  }
  const reason = restricted
    ? turn.t(`I can't order ${what}: every match breaks your diet or allergy rules.`, `${what} order nahi kar sakta: har option aapki diet ya allergy ke khilaf hai.`)
    : unavailable
      ? turn.t(`${what} is not available in ${turn.user.city} within your diet and allergy rules right now.`, `${what} abhi ${turn.user.city} mein aapke diet/allergy rules ke saath available nahi hai.`)
      : turn.t(`Nothing for ${what} fits all your limits right now.`, `Abhi ${what} mein aapki saari limits wala kuch nahi mila.`);
  if (relaxed.ok && relaxed.data.restaurants.length) {
    turn.session.options = relaxed.data.restaurants.slice(0, 3).map((r) => ({ dish_id: r.matching_dishes[0].id, name: r.matching_dishes[0].name }));
    turn.session.optionsQuantity = quantity;
  }
  const options = relaxed.ok && relaxed.data.restaurants.length
    ? "\n" + turn.t(restricted || unavailable ? "Safe alternatives:" : "Closest options (outside your limits):", restricted || unavailable ? "Safe options:" : "Sabse kareeb options (limit ke bahar):") + "\n" + list(turn, relaxed.data) +
      "\n" + turn.t("Tell me which one you'd like.", "Batao kaunsa chahiye.")
    : "";
  turn.say(reason + options);
}

async function fromRestaurant(turn: Turn, u: Utterance, quantity: number): Promise<void> {
  const found = await turn.call<Found>("search_restaurants", { query: u.restaurant, open_only: false, limit: 1 });
  const exact = found.ok ? found.data.restaurants.find((r) => r.name.toLowerCase() === u.restaurant!.toLowerCase()) : undefined;
  if (!exact) {
    const all = await turn.call<Found>("search_restaurants", { limit: 20 });
    const first = u.restaurant!.split(" ")[0].toLowerCase();
    const near = all.ok ? all.data.restaurants.filter((r) => r.name.toLowerCase().startsWith(first)).slice(0, 3) : [];
    turn.session.askedClarification = true;
    turn.session.openQuestion = turn.text;
    return turn.say(
      turn.t(`I can't find "${u.restaurant}" in ${turn.user.city}. `, `"${u.restaurant}" ${turn.user.city} mein nahi mila. `) +
      (near.length ? turn.t("Did you mean ", "Kya aapka matlab ") + near.map((r) => r.name).join(" / ") + "?" : turn.t("Which restaurant did you mean?", "Kaunsa restaurant?")),
    );
  }
  const menu = await turn.call<Menu>("get_menu", { restaurant_id: exact.id });
  if (!menu.ok) return turn.say(menu.message);
  if (!menu.data.restaurant.is_open) return turn.say(turn.t(`${exact.name} is closed right now.`, `${exact.name} abhi band hai.`));
  const picks = menu.data.dishes
    .filter((d) => u.dishTerms.every((w) => words(d.name).includes(w)) && inCategory(d.name, u.category ?? "main"))
    .filter((d) => !u.maxTotal || d.price * quantity <= u.maxTotal)
    .sort((a, b) => b.rating - a.rating || a.price - b.price);
  if (!picks.length) return turn.say(turn.t(`${exact.name} has nothing that fits your rules.`, `${exact.name} mein aapke rules wala kuch nahi hai.`));
  const res = await turn.call("add_to_cart", { dish_id: picks[0].id, quantity, replace_cart: true });
  turn.say(res.ok
    ? turn.t(`Their top-rated dish for you is ${picks[0].name} (${picks[0].rating}).`, `Aapke liye unki top-rated dish ${picks[0].name} hai (${picks[0].rating}).`)
    : res.message);
}
