import { randomBytes } from "node:crypto";
import type { Config } from "../config.ts";
import type { DB } from "../db.ts";
import { AppError } from "../errors.ts";
import { mergeConstraints, normaliseAllergens, type Diet } from "../domain/guardrails.ts";
import type { AuthService, User } from "./auth.ts";
import type { CartService } from "./cart.ts";
import type { CatalogService } from "./catalog.ts";

/** Group orders: friends with the link add to the host's cart. Only the host can preview and order. */
export class GroupService {
  constructor(private db: DB, private config: Config, private auth: AuthService, private catalog: CatalogService, private carts: CartService) {}

  create(host: User): { code: string } {
    if (!this.carts.view(host).restaurant) throw new AppError("EMPTY_CART", "Add one dish first so friends know the restaurant");
    const code = randomBytes(12).toString("base64url");
    this.db.prepare("INSERT INTO groups VALUES (?,?,?)").run(code, host.id, this.config.now() + 2 * 3600 * 1000);
    return { code };
  }

  private host(code: string): User {
    const g = this.db.prepare("SELECT host_id, expires_at FROM groups WHERE code = ?").get(code) as { host_id: string; expires_at: number } | undefined;
    if (!g || g.expires_at < this.config.now()) throw new AppError("GROUP_NOT_FOUND", "This group link is invalid or expired", 404);
    return this.auth.getUser(g.host_id);
  }

  /** Shows friends the menu and shared lines only, never the host's address or profile. */
  view(code: string, diet?: Diet, allergens: string[] = []) {
    const host = this.host(code);
    const cart = this.carts.view(host);
    if (!cart.restaurant) throw new AppError("EMPTY_CART", "The host's cart is empty now");
    const rules = mergeConstraints(this.carts.constraints(host), { diet, allergens: normaliseAllergens(allergens) });
    const menu = this.catalog.menu(host, cart.restaurant.id, rules);
    return {
      host: host.name,
      restaurant: cart.restaurant.name,
      dishes: menu.dishes.map((d) => ({ id: d.id, name: d.name, price: d.price })),
      items: cart.items.map((i) => ({ name: i.name, quantity: i.quantity, added_by: i.added_by || host.name })),
    };
  }

  add(code: string, friend: { name: string; dish_id: string; quantity: number; diet?: Diet; allergens?: string[] }) {
    const host = this.host(code);
    this.carts.add(host, { dish_id: friend.dish_id, quantity: friend.quantity, added_by: friend.name }, {
      diet: friend.diet,
      allergens: friend.allergens,
    });
    return this.view(code, friend.diet, friend.allergens);
  }
}
