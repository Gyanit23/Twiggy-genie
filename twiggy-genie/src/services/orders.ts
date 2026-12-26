import { createHash, randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import type { Config } from "../config.ts";
import { transaction, type DB } from "../db.ts";
import { AppError } from "../errors.ts";
import { dishViolations, type Constraints } from "../domain/guardrails.ts";
import type { User } from "./auth.ts";
import type { CartService, Cart } from "./cart.ts";

export const LIFECYCLE = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
export type OrderStatus = (typeof LIFECYCLE)[number] | "CANCELLED";
const CANCELLABLE: OrderStatus[] = ["PLACED", "ACCEPTED"];

export interface Order {
  id: string;
  restaurant_id: string;
  restaurant_name: string;
  status: OrderStatus;
  total: number;
  address: string;
  eta_minutes: number;
  created_at: string;
  items: { dish_id: string; name: string; price: number; quantity: number; added_by: string }[];
  history: { status: OrderStatus; at: string }[];
}

export interface PlaceResult {
  placed: boolean;
  order?: Order;
  requires_second_confirmation?: boolean;
  confirmation_id?: string;
  total: number;
  message: string;
}

const newId = (prefix: string) => `${prefix}_${randomBytes(12).toString("hex")}`;

export class OrderService {
  /** Emits "<userId>" with the order whenever one of that user's orders changes. */
  readonly events = new EventEmitter().setMaxListeners(0);

  constructor(private db: DB, private config: Config, private carts: CartService) {}

  /** Fingerprint of everything the user agreed to. Any change voids the confirmation. */
  private hash(user: User, cart: Cart, rules: Constraints): string {
    const lines = cart.items.map((i) => `${i.dish_id}:${i.quantity}:${i.price}:${i.added_by}`).sort();
    return createHash("sha256")
      .update(JSON.stringify([cart.restaurant?.id, lines, user.address, user.lat, user.lng, rules.diet, rules.allergens]))
      .digest("hex");
  }

  private validate(user: User, cart: Cart, rules: Constraints): void {
    if (!cart.restaurant || !cart.items.length) throw new AppError("EMPTY_CART", "Your cart is empty");
    if (!cart.restaurant.is_open) throw new AppError("RESTAURANT_CLOSED", `${cart.restaurant.name} is closed and cannot take orders`, 409);
    for (const item of cart.items) {
      const bad = dishViolations(item, rules);
      if (bad.length) throw new AppError("RESTRICTION_VIOLATION", `${item.name} ${bad.join(", ")}. Remove it first.`, 422);
    }
    if (rules.maxTotal !== undefined && cart.total > rules.maxTotal)
      throw new AppError("OVER_LIMIT", `Total ₹${cart.total} is above your limit of ₹${rules.maxTotal}`, 422);
    if (rules.maxEta !== undefined && cart.eta_minutes! > rules.maxEta)
      throw new AppError("TOO_SLOW", `ETA ${cart.eta_minutes} min is above your limit of ${rules.maxEta}`, 422);
  }

  private createConfirmation(userId: string, cartHash: string, total: number, secondStep: boolean) {
    const id = newId("cnf");
    const expires = this.config.now() + this.config.confirmationTtlSeconds * 1000;
    this.db.prepare("INSERT INTO confirmations VALUES (?,?,?,?,?,?,NULL)").run(id, userId, cartHash, total, secondStep ? 1 : 0, expires);
    return { id, expires };
  }

  preview(user: User, extra: Partial<Constraints> = {}) {
    const cart = this.carts.view(user);
    const rules = this.carts.constraints(user, extra);
    this.validate(user, cart, rules);
    const conf = this.createConfirmation(user.id, this.hash(user, cart, this.carts.constraints(user)), cart.total, false);
    return {
      confirmation_id: conf.id,
      expires_at: new Date(conf.expires).toISOString(),
      cart,
      delivery_address: `${user.address}, ${user.city}`,
      requires_second_confirmation: cart.total > this.config.highValueThreshold,
    };
  }

  place(user: User, confirmationId: string, confirmHighValue = false): PlaceResult {
    const order = transaction(this.db, (): PlaceResult => {
      const conf = this.db.prepare("SELECT * FROM confirmations WHERE id = ? AND user_id = ?").get(confirmationId, user.id) as
        | { cart_hash: string; total: number; second_step: number; expires_at: number; used_at: number | null }
        | undefined;
      if (!conf) throw new AppError("INVALID_CONFIRMATION", "Unknown confirmation id. Call preview_order first.", 403);
      if (conf.used_at !== null) throw new AppError("CONFIRMATION_USED", "This confirmation id was already used", 409);
      if (conf.expires_at <= this.config.now()) throw new AppError("CONFIRMATION_EXPIRED", "Confirmation expired. Preview the order again.", 410);
      const cart = this.carts.view(user);
      const rules = this.carts.constraints(user);
      this.validate(user, cart, rules);
      if (this.hash(user, cart, rules) !== conf.cart_hash)
        throw new AppError("CART_CHANGED", "The cart or address changed after the preview. Preview again.", 409);
      this.db.prepare("UPDATE confirmations SET used_at = ? WHERE id = ?").run(this.config.now(), confirmationId);

      // Above the threshold the first call never orders, whatever flag the caller sends.
      if (cart.total > this.config.highValueThreshold && !(conf.second_step && confirmHighValue)) {
        const next = this.createConfirmation(user.id, conf.cart_hash, cart.total, true);
        return {
          placed: false,
          requires_second_confirmation: true,
          confirmation_id: next.id,
          total: cart.total,
          message: `This order is ₹${cart.total}, above ₹${this.config.highValueThreshold}. Ask the user to confirm again, then call place_order with this new confirmation_id and confirm_high_value=true.`,
        };
      }

      const id = newId("ord");
      const now = this.config.now();
      this.db
        .prepare("INSERT INTO orders VALUES (?,?,?,?,?,?,?,?,?,?)")
        .run(id, user.id, cart.restaurant!.id, confirmationId, "PLACED", cart.total, `${user.address}, ${user.city}`, cart.eta_minutes!, now, now);
      const item = this.db.prepare("INSERT INTO order_items VALUES (?,?,?,?,?,?)");
      for (const i of cart.items) item.run(id, i.dish_id, i.name, i.price, i.quantity, i.added_by);
      this.db.prepare("INSERT INTO order_events VALUES (?,?,?)").run(id, "PLACED", now);
      this.carts.clear(user.id);
      return { placed: true, order: this.get(user.id, id), total: cart.total, message: `Order ${id} placed` };
    });
    if (order.order) this.events.emit(user.id, order.order);
    return order;
  }

  /** Scoped to the owner: another user's order id looks exactly like a missing one. */
  get(userId: string, orderId?: string): Order {
    const row = (
      orderId
        ? this.db.prepare("SELECT * FROM orders WHERE id = ? AND user_id = ?").get(orderId, userId)
        : this.db.prepare("SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(userId)
    ) as Record<string, never> | undefined;
    if (!row) throw new AppError("ORDER_NOT_FOUND", "No such order", 404);
    const { name } = this.db.prepare("SELECT name FROM restaurants WHERE id = ?").get(row.restaurant_id) as { name: string };
    return {
      id: row.id,
      restaurant_id: row.restaurant_id,
      restaurant_name: name,
      status: row.status,
      total: row.total,
      address: row.address,
      eta_minutes: row.eta_minutes,
      created_at: new Date(row.created_at).toISOString(),
      items: this.db.prepare("SELECT dish_id,name,price,quantity,added_by FROM order_items WHERE order_id = ?").all(row.id).map((i) => ({ ...i })) as never,
      history: (this.db.prepare("SELECT status, at FROM order_events WHERE order_id = ? ORDER BY rowid").all(row.id) as { status: OrderStatus; at: number }[])
        .map((e) => ({ status: e.status, at: new Date(e.at).toISOString() })),
    };
  }

  list(userId: string): Order[] {
    const ids = this.db.prepare("SELECT id FROM orders WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 20").all(userId) as { id: string }[];
    return ids.map(({ id }) => this.get(userId, id));
  }

  private setStatus(userId: string, orderId: string, status: OrderStatus): Order {
    const now = this.config.now();
    this.db.prepare("UPDATE orders SET status = ?, updated_at = ? WHERE id = ?").run(status, now, orderId);
    this.db.prepare("INSERT INTO order_events VALUES (?,?,?)").run(orderId, status, now);
    const order = this.get(userId, orderId);
    this.events.emit(userId, order);
    return order;
  }

  cancel(userId: string, orderId: string): Order {
    const order = this.get(userId, orderId);
    if (!CANCELLABLE.includes(order.status))
      throw new AppError("CANNOT_CANCEL", `An order that is ${order.status} cannot be cancelled`, 409);
    return this.setStatus(userId, order.id, "CANCELLED");
  }

  /** One simulator step: moves every order that has waited long enough to its next status. */
  tick(): void {
    const due = this.db
      .prepare("SELECT id, user_id, status FROM orders WHERE status NOT IN ('DELIVERED','CANCELLED') AND updated_at <= ?")
      .all(this.config.now() - this.config.simStepSeconds * 1000) as { id: string; user_id: string; status: (typeof LIFECYCLE)[number] }[];
    for (const o of due) this.setStatus(o.user_id, o.id, LIFECYCLE[LIFECYCLE.indexOf(o.status) + 1]);
  }
}
