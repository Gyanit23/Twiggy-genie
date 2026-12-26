import type { Config } from "./config.ts";
import { openDb } from "./db.ts";
import { AuthService } from "./services/auth.ts";
import { CartService } from "./services/cart.ts";
import { CatalogService } from "./services/catalog.ts";
import { GroupService } from "./services/group.ts";
import { OrderService } from "./services/orders.ts";

export function createContext(config: Config) {
  const db = openDb(config.dbPath, config.dataDir);
  const auth = new AuthService(db, config);
  const catalog = new CatalogService(db, config);
  const carts = new CartService(db, config, catalog);
  const orders = new OrderService(db, config, carts);
  const groups = new GroupService(db, config, auth, catalog, carts);
  return { config, db, auth, catalog, carts, orders, groups };
}

export type Context = ReturnType<typeof createContext>;
