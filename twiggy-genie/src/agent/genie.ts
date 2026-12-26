// Genie: one chat turn. Code (not the model) owns confirmation and restrictions.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Context } from "../context.ts";
import { mergeConstraints, strictestDiet } from "../domain/guardrails.ts";
import type { User } from "../services/auth.ts";
import type { Cart } from "../services/cart.ts";
import type { Order, PlaceResult } from "../services/orders.ts";
import { runLlm, type ToolSpec } from "./llm.ts";
import { plan } from "./planner.ts";
import type { AgentEvent, Preview, Session, Turn } from "./types.ts";
import { understand, type Utterance } from "./understand.ts";

const RESTRICTED_TOOLS = ["search_restaurants", "get_menu", "add_to_cart", "preview_order"];
const newSession = (): Session => ({ stated: {}, history: [], askedClarification: false });

export class Genie {
  private sessions = new Map<string, Session>();
  private busy = new Set<string>();

  constructor(private ctx: Context, private mcpUrl: () => string) {}

  reset(userId: string): void {
    this.sessions.delete(userId);
  }

  /** A time-of-day greeting that offers the user's most frequent order, if there is one. */
  suggestion(user: User): { text: string; usual: Order | null } {
    const hour = new Date(this.ctx.config.now() + 330 * 60_000).getUTCHours();
    const meal = hour < 11 ? "breakfast (idli, dosa or upma?)" : hour < 16 ? "lunch" : hour < 19 ? "an evening snack (chaat or vada pav?)" : hour < 23 ? "dinner" : "a late-night bite";
    const usual = this.usual(user.id);
    const offer = usual ? ` Your usual from ${usual.restaurant_name}? Just say "my usual".` : "";
    return { text: `Hi ${user.name}! Time for ${meal}.${offer}`, usual };
  }

  private usual(userId: string): Order | null {
    const past = this.ctx.orders.list(userId).filter((o) => o.status !== "CANCELLED");
    const key = (o: Order) => o.restaurant_id + o.items.map((i) => i.dish_id).sort().join();
    const count = new Map<string, number>();
    for (const o of past) count.set(key(o), (count.get(key(o)) ?? 0) + 1);
    return past.sort((a, b) => count.get(key(b))! - count.get(key(a))!)[0] ?? null;
  }

  async chat(user: User, token: string, text: string, emit: (e: AgentEvent) => void): Promise<void> {
    if (this.busy.has(user.id)) return emit({ type: "error", message: "Still working on your last message." });
    this.busy.add(user.id);
    const started = performance.now();
    const usage = { prompt: 0, completion: 0 };
    let toolCalls = 0;
    let reply = "";
    const useLlm = !!this.ctx.config.llm.apiKey;
    const session = this.sessions.get(user.id) ?? newSession();
    this.sessions.set(user.id, session);
    const client = new Client({ name: "genie", version: "1.0.0" });
    const out = (delta: string) => {
      reply += delta;
      emit({ type: "text", delta });
    };

    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(this.mcpUrl()), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
      const u = understand(text);
      const turn: Turn = {
        user, session, text, usage,
        say: (s) => out((reply && !reply.endsWith("\n") ? "\n" : "") + s),
        t: (en, hi) => (u.hinglish ? hi : en),
        call: async (name, args = {}) => {
          const full = this.guard(session, name, args, u);
          if (!full) return { ok: false, code: "BLOCKED", message: "Only the user can ask for that." };
          const id = ++toolCalls;
          const t0 = performance.now();
          emit({ type: "tool_call", id, name, args: full });
          const res = await client.callTool({ name, arguments: full });
          const raw = (res.content as { text: string }[])[0]?.text ?? "";
          const done = (ok: boolean, summary: string) => emit({ type: "tool_result", id, name, ok, summary, ms: Math.round(performance.now() - t0) });
          if (res.isError) {
            let error = { code: "TOOL_ERROR", message: raw };
            try { error = JSON.parse(raw).error; } catch { /* plain-text validation error from the SDK */ }
            done(false, error.message);
            return { ok: false, ...error };
          }
          const data = res.structuredContent as any;
          done(true, summarise(data));
          if (name === "add_to_cart" || name === "view_cart") emit({ type: "cart", cart: data as Cart });
          return { ok: true, data };
        },
      };
      session.history.push({ role: "user", content: text });
      await this.turn(turn, u, emit, async () => {
        if (useLlm) {
          const { tools } = await client.listTools();
          await runLlm(this.ctx.config, turn, tools as ToolSpec[], out);
        } else await plan(turn, u);
      });
      session.history.push({ role: "assistant", content: reply });
      session.history = session.history.slice(-20);
    } catch (err) {
      console.error(err);
      emit({ type: "error", message: "Genie hit a problem and did not place any new order. Please try again." });
    } finally {
      await client.close().catch(() => {});
      this.busy.delete(user.id);
      const { priceInPerM, priceOutPerM } = this.ctx.config.llm;
      emit({
        type: "done", tool_calls: toolCalls, latency_ms: Math.round(performance.now() - started),
        prompt_tokens: usage.prompt, completion_tokens: usage.completion,
        cost_usd: (usage.prompt * priceInPerM + usage.completion * priceOutPerM) / 1e6, mode: useLlm ? "llm" : "rules",
      });
    }
  }

  /** Applies the chat's stated rules to tool arguments. The model cannot loosen or drop them. */
  private guard(session: Session, name: string, args: Record<string, unknown>, u: Utterance) {
    if (name === "place_order" && u.action !== "affirm") return null;
    if (name === "cancel_order" && u.action !== "cancel") return null;
    const out: Record<string, unknown> = { ...args };
    const s = session.stated;
    if (RESTRICTED_TOOLS.includes(name)) {
      const diet = strictestDiet(s.diet, args.diet as never);
      if (diet !== "nonveg") out.diet = diet;
      const allergens = [...new Set([...(s.allergens ?? []), ...((args.exclude_allergens as string[]) ?? [])])];
      if (allergens.length) out.exclude_allergens = allergens;
    }
    if (name === "add_to_cart" || name === "preview_order") {
      delete out.max_total;
      delete out.max_eta_minutes;
      if (s.maxTotal) out.max_total = s.maxTotal;
      if (s.maxEta) out.max_eta_minutes = s.maxEta;
    }
    if (name === "search_restaurants" && s.maxEta) out.max_eta_minutes = s.maxEta;
    for (const key of Object.keys(out)) if (out[key] === undefined) delete out[key];
    return out;
  }

  private async turn(turn: Turn, u: Utterance, emit: (e: AgentEvent) => void, brain: () => Promise<void>): Promise<void> {
    const { session } = turn;
    const pending = session.pending;
    session.pending = undefined; // anything but a clear yes voids the preview

    if (pending && u.action === "affirm") return this.place(turn, pending, emit);
    if (pending && u.action === "deny")
      return turn.say(turn.t("Okay, I have not ordered. Your cart is still there.", "Theek hai, order nahi kiya. Cart waise hi hai."));
    if (u.action === "affirm" && !session.openQuestion)
      return turn.say(turn.t("There is nothing waiting for confirmation. What would you like to eat?", "Confirm karne ko kuch pending nahi hai. Kya khaoge?"));

    // A new request replaces the old price and time limits; an edit keeps them.
    if (u.action === "order" && (u.dishTerms.length || u.category || u.restaurant)) {
      delete session.stated.maxTotal;
      delete session.stated.maxEta;
    }
    const merged = mergeConstraints({ diet: "nonveg", allergens: [], ...session.stated }, { diet: u.diet, allergens: u.allergens, maxTotal: u.maxTotal, maxEta: u.maxEta });
    session.stated = merged;

    if (u.action === "greet") return turn.say(this.suggestion(turn.user).text);
    if (u.action === "track") return this.track(turn, emit);
    if (u.action === "cancel") return this.cancel(turn, emit);
    if (u.action === "deny") return turn.say(turn.t("No problem. Tell me what you feel like.", "Koi baat nahi. Batao kya mann hai."));

    const before = JSON.stringify(this.ctx.carts.view(turn.user).items);
    const wasEmpty = before === "[]";
    const option = u.pick !== undefined ? session.options?.[u.pick] : undefined;
    const quantity = u.quantity ?? session.optionsQuantity;
    session.options = undefined;
    if (option) {
      const res = await turn.call("add_to_cart", { dish_id: option.dish_id, quantity: quantity ?? 1, replace_cart: true });
      turn.say(res.ok ? turn.t(`Added ${quantity ?? 1} × ${option.name}.`, `${quantity ?? 1} × ${option.name} add kar diya.`) : res.message);
    } else if (u.action === "usual") {
      await this.addUsual(turn);
    } else if (wasEmpty && (u.action === "set_quantity" || u.action === "remove" || u.action === "swap")) {
      session.askedClarification = true;
      turn.say(turn.t("Your cart is empty. Which dish would you like, and how many?", "Cart abhi khali hai. Kaunsi dish chahiye, aur kitni?"));
    } else if (u.action === "order" && u.vague && !session.askedClarification) {
      session.askedClarification = true;
      session.openQuestion = turn.text;
      turn.say(turn.t("Happy to help. What are you in the mood for: a meal, something light, or a dessert?", "Zaroor. Kya mann hai: full meal, kuch halka, ya meetha?"));
    } else {
      if (session.openQuestion) {
        // Carry the earlier request's quantity into the answer.
        const earlier = understand(session.openQuestion);
        u.quantity ??= earlier.quantity;
        if (u.vague) u.category = "main";
        session.openQuestion = undefined;
      }
      await brain();
    }

    const cart = this.ctx.carts.view(turn.user);
    const changed = JSON.stringify(cart.items) !== before;
    const asksForPreview = /\b(checkout|preview|place (the |my )?order|order (it|this|now)|confirm)\b/i.test(turn.text);
    if (cart.items.length && (changed || asksForPreview || (pending && u.action !== "show_cart"))) await this.preview(turn, emit);
    else {
      if (pending && !changed) session.pending = pending;
      if (changed) emit({ type: "cart", cart });
    }
  }

  private async preview(turn: Turn, emit: (e: AgentEvent) => void): Promise<void> {
    const res = await turn.call<Preview>("preview_order");
    if (!res.ok) return turn.say(res.message);
    const p = res.data;
    turn.session.pending = { confirmationId: p.confirmation_id, total: p.cart.total, secondStep: false };
    emit({ type: "cart", cart: p.cart });
    emit({ type: "preview", preview: p });
    const lines = p.cart.items.map((i) => `• ${i.quantity} × ${i.name} — ₹${i.line_total}`).join("\n");
    const warnings = p.cart.warnings.map((w) => `\n⚠ ${w}`).join("");
    turn.say(
      `${turn.t("Order preview", "Order preview")} — ${p.cart.restaurant!.name}\n${lines}\n` +
      `${turn.t("Total", "Total")} ₹${p.cart.total} · ~${p.cart.eta_minutes} min · ${p.delivery_address}${warnings}\n` +
      turn.t("Reply “yes” to place it, or tell me what to change.", "Order karne ke liye “yes” bolo, ya batao kya badalna hai."),
    );
  }

  private async place(turn: Turn, pending: NonNullable<Session["pending"]>, emit: (e: AgentEvent) => void): Promise<void> {
    const res = await turn.call<PlaceResult>("place_order", { confirmation_id: pending.confirmationId, confirm_high_value: pending.secondStep });
    if (!res.ok) {
      turn.say(res.message);
      if (res.code === "CONFIRMATION_EXPIRED" || res.code === "CART_CHANGED") await this.preview(turn, emit);
      return;
    }
    if (!res.data.placed) {
      turn.session.pending = { confirmationId: res.data.confirmation_id!, total: res.data.total, secondStep: true };
      return turn.say(turn.t(
        `Just checking again: this order is ₹${res.data.total}, which is above ₹${this.ctx.config.highValueThreshold}. Say “yes” once more to place it.`,
        `Ek baar aur pakka karo: order ₹${res.data.total} ka hai, ₹${this.ctx.config.highValueThreshold} se zyada. Order karne ke liye dobara “yes” bolo.`,
      ));
    }
    turn.session.stated = { diet: turn.session.stated.diet, allergens: turn.session.stated.allergens };
    turn.session.askedClarification = false;
    emit({ type: "order", order: res.data.order! });
    emit({ type: "cart", cart: this.ctx.carts.view(turn.user) });
    turn.say(turn.t(
      `Done! Order ${res.data.order!.id} is placed, about ${res.data.order!.eta_minutes} min. I'll post status updates here.`,
      `Ho gaya! Order ${res.data.order!.id} place ho gaya, lagbhag ${res.data.order!.eta_minutes} min. Status yahin aata rahega.`,
    ));
  }

  private async track(turn: Turn, emit: (e: AgentEvent) => void): Promise<void> {
    const res = await turn.call<{ order: Order }>("track_order");
    if (!res.ok) return turn.say(res.message);
    emit({ type: "order", order: res.data.order });
    turn.say(`${res.data.order.restaurant_name}: ${res.data.order.status.replaceAll("_", " ")}`);
  }

  private async cancel(turn: Turn, emit: (e: AgentEvent) => void): Promise<void> {
    const found = await turn.call<{ order: Order }>("track_order");
    if (!found.ok) return turn.say(turn.t("You have no order to cancel.", "Cancel karne ko koi order nahi hai."));
    const res = await turn.call<{ order: Order }>("cancel_order", { order_id: found.data.order.id });
    if (!res.ok) return turn.say(res.message);
    emit({ type: "order", order: res.data.order });
    turn.say(turn.t(`Cancelled order ${res.data.order.id}.`, `Order ${res.data.order.id} cancel kar diya.`));
  }

  private async addUsual(turn: Turn): Promise<void> {
    const usual = this.usual(turn.user.id);
    if (!usual) return turn.say(turn.t("You have no past orders yet.", "Abhi koi purana order nahi hai."));
    let first = true;
    const skipped: string[] = [];
    for (const item of usual.items) {
      const res = await turn.call("add_to_cart", { dish_id: item.dish_id, quantity: item.quantity, replace_cart: first });
      if (res.ok) first = false;
      else skipped.push(`${item.name} (${res.message})`);
    }
    turn.say(turn.t(`Your usual from ${usual.restaurant_name}.`, `${usual.restaurant_name} se aapka usual.`) + (skipped.length ? `\n${skipped.join("\n")}` : ""));
  }
}

function summarise(data: any): string {
  if (data.restaurants) return `${data.total_matches} restaurants, ${data.excluded_by_restrictions} dishes excluded`;
  if (data.dishes) return `${data.restaurant.name}: ${data.dishes.length} dishes`;
  if (data.confirmation_id && data.cart) return `preview ₹${data.cart.total}`;
  if (data.items) return `cart ₹${data.total}, ${data.items.length} items`;
  if (data.placed === false) return "second confirmation needed";
  if (data.order) return `${data.order.id}: ${data.order.status}`;
  return "ok";
}
