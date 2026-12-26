import type { Config } from "../config.ts";
import type { DB } from "../db.ts";
import { AppError } from "../errors.ts";
import { inCategory, type Category } from "../domain/categories.ts";
import { etaMinutes, withinHours } from "../domain/delivery.ts";
import { dishViolations, mergeConstraints, type Constraints, type DishFacts } from "../domain/guardrails.ts";
import { userConstraints, type User } from "./auth.ts";

export interface Restaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface Dish extends DishFacts {
  id: string;
  restaurant_id: string;
  spice_level: number;
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface SearchFilters {
  query?: string;
  cuisine?: string;
  category?: Category;
  veg_only?: boolean;
  min_price?: number;
  max_price?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  spice_min?: number;
  spice_max?: number;
  open_only?: boolean;
  limit?: number;
}

export const words = (s: string) => s.toLowerCase().split(/[^a-z]+/).filter(Boolean).map((w) => w.replace(/(?<=..[^s])s$/, ""));

export class CatalogService {
  constructor(private db: DB, private config: Config) {}

  isOpen(r: Restaurant): boolean {
    return r.is_open && (!this.config.enforceOpenHours || withinHours(r.open_hours, this.config.now()));
  }

  restaurant(id: string): Restaurant {
    const r = this.db
      .prepare("SELECT id,name,city,cuisine,lat,lng,rating,open_hours,is_open,price_band FROM restaurants WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    if (!r) throw new AppError("RESTAURANT_NOT_FOUND", `No restaurant ${id}`, 404);
    return { ...(r as unknown as Restaurant), is_open: !!r.is_open };
  }

  dish(id: string): Dish {
    const d = this.db.prepare("SELECT * FROM dishes WHERE id = ?").get(id);
    if (!d) throw new AppError("DISH_NOT_FOUND", `No dish ${id}`, 404);
    return toDish(d);
  }

  private dishesOf(restaurantId: string): Dish[] {
    return this.db.prepare("SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY id").all(restaurantId).map(toDish);
  }

  search(user: User, filters: SearchFilters, extra: Partial<Constraints> = {}) {
    const c = mergeConstraints(userConstraints(user), {
      ...extra,
      diet: filters.veg_only ? mergeConstraints(userConstraints(user), { diet: extra.diet ?? "veg" }).diet : extra.diet,
    });
    if (filters.veg_only && (c.diet === "nonveg" || c.diet === "eggetarian")) c.diet = "veg";
    const terms = words(filters.query ?? "");
    const rows = this.db.prepare("SELECT id FROM restaurants WHERE city = ? ORDER BY id").all(user.city) as { id: string }[];
    let excluded = 0;
    const results: {
      id: string; name: string; cuisine: string; rating: number; price_band: number; is_open: boolean;
      eta_minutes: number; matching_dishes: (Dish & { eta_minutes: number })[];
    }[] = [];
    for (const { id } of rows) {
      const r = this.restaurant(id);
      if ((filters.open_only ?? true) && !this.isOpen(r)) continue;
      if (filters.cuisine && r.cuisine.toLowerCase() !== filters.cuisine.toLowerCase()) continue;
      if (filters.min_rating && r.rating < filters.min_rating) continue;
      const nameHit = terms.length > 0 && words(r.name).join(" ") === terms.join(" ");
      const matches: (Dish & { eta_minutes: number })[] = [];
      for (const d of this.dishesOf(id)) {
        if (!nameHit && !terms.every((t) => words(d.name).includes(t))) continue;
        if (filters.category && !inCategory(d.name, filters.category)) continue;
        if (filters.min_price !== undefined && d.price < filters.min_price) continue;
        if (filters.max_price !== undefined && d.price > filters.max_price) continue;
        if (filters.spice_min !== undefined && d.spice_level < filters.spice_min) continue;
        if (filters.spice_max !== undefined && d.spice_level > filters.spice_max) continue;
        const eta = etaMinutes(d.prep_minutes, r, user);
        if (filters.max_eta_minutes !== undefined && eta > filters.max_eta_minutes) continue;
        if (dishViolations(d, c).length) excluded++;
        else matches.push({ ...d, eta_minutes: eta });
      }
      if (!matches.length) continue;
      matches.sort((a, b) => b.rating - a.rating || a.price - b.price || a.id.localeCompare(b.id));
      results.push({
        id: r.id,
        name: r.name,
        cuisine: r.cuisine,
        rating: r.rating,
        price_band: r.price_band,
        is_open: this.isOpen(r),
        eta_minutes: Math.min(...matches.map((m) => m.eta_minutes)),
        matching_dishes: matches.slice(0, 3),
      });
    }
    const score = (x: (typeof results)[number]) => x.matching_dishes[0].rating + x.rating - x.eta_minutes / 100;
    results.sort((a, b) => score(b) - score(a) || a.id.localeCompare(b.id));
    return { restaurants: results.slice(0, filters.limit ?? 8), total_matches: results.length, excluded_by_restrictions: excluded };
  }

  menu(user: User, restaurantId: string, extra: Partial<Constraints> = {}, includeBlocked = false) {
    const r = this.restaurant(restaurantId);
    const c = mergeConstraints(userConstraints(user), extra);
    const all = this.dishesOf(restaurantId).map((d) => {
      const blocked = dishViolations(d, c);
      return { ...d, eta_minutes: etaMinutes(d.prep_minutes, r, user), allowed: !blocked.length, blocked_reasons: blocked };
    });
    return {
      restaurant: { id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, rating: r.rating, is_open: this.isOpen(r), deliverable: r.city === user.city },
      dishes: includeBlocked ? all : all.filter((d) => d.allowed),
      hidden_by_restrictions: all.filter((d) => !d.allowed).length,
    };
  }
}

function toDish(row: unknown): Dish {
  const d = row as Record<string, unknown>;
  return { ...(d as unknown as Dish), jain_friendly: !!d.jain_friendly, allergens: JSON.parse(d.allergens as string) };
}
