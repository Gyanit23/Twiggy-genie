import { transaction, type DB } from "../db.ts";
import type { Config } from "../config.ts";
import { AppError } from "../errors.ts";
import { etaMinutes } from "../domain/delivery.ts";
import { dishViolations, mergeConstraints, unlabelledAllergens, type Constraints } from "../domain/guardrails.ts";
import { userConstraints, type User } from "./auth.ts";
import type { CatalogService, Dish } from "./catalog.ts";

export interface CartLine {
  dish_id: string;
  name: string;
  quantity: number;
  price: number;
  line_total: number;
  veg_type: Dish["veg_type"];
  jain_friendly: boolean;
  allergens: string[];
  spice_level: number;
  prep_minutes: number;
  added_by: string;
}

export interface Cart {
  restaurant: { id: string; name: string; is_open: boolean } | null;
  items: CartLine[];
  total: number;
  eta_minutes: number;
  warnings: string[];
}

export interface AddInput {
  dish_id: string;
  quantity?: number;
  mode?: "add" | "set";
  replace_cart?: boolean;
  added_by?: string;
}

const EMPTY: Cart = { restaurant: null, items: [], total: 0, eta_minutes: 0, warnings: [] };
export const MAX_QUANTITY = 50;

export class CartService {
  constructor(private db: DB, private config: Config, private catalog: CatalogService) {}

  /** Profile rules plus any stricter ones stated while building this cart. */
  constraints(user: User, extra: Partial<Constraints> = {}): Constraints {
    const row = this.db.prepare("SELECT constraints FROM carts WHERE user_id = ?").get(user.id) as { constraints: string } | undefined;
    const stored: Partial<Constraints> = row ? JSON.parse(row.constraints) : {};
    return mergeConstraints(mergeConstraints(userConstraints(user), stored), extra);
  }

  view(user: User): Cart {
    const head = this.db.prepare("SELECT restaurant_id FROM carts WHERE user_id = ?").get(user.id) as { restaurant_id: string } | undefined;
    if (!head) return { ...EMPTY };
    const r = this.catalog.restaurant(head.restaurant_id);
    const rows = this.db
      .prepare("SELECT dish_id, quantity, added_by FROM cart_items WHERE user_id = ? ORDER BY rowid")
      .all(user.id) as { dish_id: string; quantity: number; added_by: string }[];
    const items = rows.map(({ dish_id, quantity, added_by }) => {
      const d = this.catalog.dish(dish_id);
      return {
        dish_id, name: d.name, quantity, price: d.price, line_total: d.price * quantity, veg_type: d.veg_type,
        jain_friendly: d.jain_friendly, allergens: d.allergens, spice_level: d.spice_level, prep_minutes: d.prep_minutes, added_by,
      };
    });
    const total = items.reduce((s, i) => s + i.line_total, 0);
    const warnings: string[] = [];
    if (total > user.budget) warnings.push(`Total ₹${total} is above your default budget of ₹${user.budget}.`);
    if (total > this.config.highValueThreshold) warnings.push(`Orders above ₹${this.config.highValueThreshold} need a second confirmation.`);
    const unknown = unlabelledAllergens(this.constraints(user).allergens);
    if (unknown.length) warnings.push(`The menu data does not label: ${unknown.join(", ")}. Please check with the restaurant.`);
    return {
      restaurant: { id: r.id, name: r.name, is_open: this.catalog.isOpen(r) },
      items,
      total,
      eta_minutes: items.length ? etaMinutes(Math.max(...items.map((i) => i.prep_minutes)), r, user) : 0,
      warnings,
    };
  }

  add(user: User, input: AddInput, extra: Partial<Constraints> = {}): Cart {
    const { dish_id, quantity = 1, mode = "add", replace_cart = false, added_by = "" } = input;
    if (!Number.isInteger(quantity) || quantity < 0 || quantity > MAX_QUANTITY || (quantity === 0 && mode !== "set"))
      throw new AppError("BAD_QUANTITY", `Quantity must be 1-${MAX_QUANTITY} (0 with mode "set" removes the dish)`);
    return transaction(this.db, () => {
      if (mode === "set" && quantity === 0) {
        this.db.prepare("DELETE FROM cart_items WHERE user_id = ? AND dish_id = ?").run(user.id, dish_id);
        this.db.prepare("DELETE FROM carts WHERE user_id = ? AND NOT EXISTS (SELECT 1 FROM cart_items WHERE user_id = ?)").run(user.id, user.id);
        return this.view(user);
      }
      const dish = this.catalog.dish(dish_id);
      const r = this.catalog.restaurant(dish.restaurant_id);
      if (r.city !== user.city) throw new AppError("NOT_DELIVERABLE", `${r.name} is in ${r.city}; you are in ${user.city}`);
      if (!this.catalog.isOpen(r)) throw new AppError("RESTAURANT_CLOSED", `${r.name} is closed and cannot take orders`, 409);
      const head = this.db.prepare("SELECT restaurant_id FROM carts WHERE user_id = ?").get(user.id) as { restaurant_id: string } | undefined;
      if (replace_cart) this.db.prepare("DELETE FROM carts WHERE user_id = ?").run(user.id);
      else if (head && head.restaurant_id !== r.id)
        throw new AppError("CART_OTHER_RESTAURANT", "Your cart has items from another restaurant. Use replace_cart to start over.", 409);

      const rules = this.constraints(user, extra);
      const blocked = dishViolations(dish, rules);
      if (blocked.length) throw new AppError("RESTRICTION_VIOLATION", `Cannot add ${dish.name}: ${blocked.join(", ")}`, 422, { reasons: blocked });
      // Rules stated now must also hold for what is already in the cart.
      // A group member's rules apply to what they add, not to other people's lines.
      for (const line of added_by ? [] : this.view(user).items) {
        const bad = dishViolations(line, rules);
        if (bad.length) throw new AppError("RESTRICTION_VIOLATION", `${line.name} already in the cart ${bad.join(", ")}. Remove it first.`, 422);
      }

      // Group members' own rules are checked but not stored on the host's cart.
      const stored = added_by ? this.constraints(user) : rules;
      this.db
        .prepare("INSERT INTO carts VALUES (?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET constraints = excluded.constraints, updated_at = excluded.updated_at")
        .run(user.id, r.id, JSON.stringify(stored), this.config.now());
      const existing = this.db
        .prepare("SELECT quantity FROM cart_items WHERE user_id = ? AND dish_id = ? AND added_by = ?")
        .get(user.id, dish_id, added_by) as { quantity: number } | undefined;
      const next = mode === "set" ? quantity : quantity + (existing?.quantity ?? 0);
      if (next > MAX_QUANTITY) throw new AppError("BAD_QUANTITY", `At most ${MAX_QUANTITY} of one dish`);
      if (mode === "set") this.db.prepare("DELETE FROM cart_items WHERE user_id = ? AND dish_id = ?").run(user.id, dish_id);
      this.db
        .prepare("INSERT INTO cart_items VALUES (?,?,?,?) ON CONFLICT(user_id,dish_id,added_by) DO UPDATE SET quantity = excluded.quantity")
        .run(user.id, dish_id, added_by, next);

      const cart = this.view(user);
      if (rules.maxTotal !== undefined && cart.total > rules.maxTotal)
        throw new AppError("OVER_LIMIT", `That makes the total ₹${cart.total}, above your limit of ₹${rules.maxTotal}`, 422, { total: cart.total });
      if (rules.maxEta !== undefined && cart.eta_minutes! > rules.maxEta)
        throw new AppError("TOO_SLOW", `That would take ${cart.eta_minutes} minutes, above your limit of ${rules.maxEta}`, 422);
      return cart;
    });
  }

  clear(userId: string): void {
    this.db.prepare("DELETE FROM carts WHERE user_id = ?").run(userId);
  }
}
