import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { fileURLToPath } from "node:url";
import express, { type NextFunction, type Request, type Response } from "express";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { Genie } from "./agent/genie.ts";
import type { Config } from "./config.ts";
import { createContext } from "./context.ts";
import { CATEGORIES } from "./domain/categories.ts";
import { DIETS } from "./domain/guardrails.ts";
import { AppError } from "./errors.ts";
import { handleMcp } from "./mcp/server.ts";
import { profileSchema, signupSchema, type User } from "./services/auth.ts";

const num = z.coerce.number().optional();
const bool = z.enum(["true", "false"]).transform((v) => v === "true").optional();
const searchQuery = z.object({
  query: z.string().max(100).optional(), cuisine: z.string().optional(), category: z.enum(CATEGORIES).optional(),
  veg_only: bool, open_only: bool, min_price: num, max_price: num, min_rating: num, max_eta_minutes: num,
  spice_min: num, spice_max: num, limit: z.coerce.number().int().min(1).max(50).optional(),
});
const evalProfile = z.object({
  diet: z.enum(DIETS),
  allergens: z.array(z.string()).default([]),
  city: z.string(),
  budget: z.number().int().positive().default(500),
});

/** Fixed-window limiter for the unauthenticated endpoints that guess or create credentials. */
function rateLimit(perMinute: number) {
  const hits = new Map<string, { n: number; reset: number }>();
  return (req: Request, _res: Response, next: NextFunction) => {
    const now = Date.now();
    const key = req.ip ?? "?";
    const h = hits.get(key);
    if (!h || h.reset < now) hits.set(key, { n: 1, reset: now + 60_000 });
    else if (++h.n > perMinute) return next(new AppError("RATE_LIMITED", "Too many attempts, wait a minute", 429));
    next();
  };
}

function sse(res: Response): (data: unknown) => void {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" });
  res.flushHeaders();
  return (data) => void (!res.writableEnded && res.write(`data: ${JSON.stringify(data)}\n\n`));
}

export function createApp(config: Config) {
  const ctx = createContext(config);
  let port = config.port;
  const genie = new Genie(ctx, () => `http://127.0.0.1:${port}/mcp`);
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use((_req, res, next) => {
    res.set({
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'self'; connect-src 'self'; style-src 'self'; script-src 'self'",
    });
    next();
  });
  app.use(express.json({ limit: "100kb" }));

  const user = (req: Request): User => ctx.auth.authenticate(req.headers.authorization);
  const limited = rateLimit(30);

  app.get("/health", (_req, res) => void res.json({ ok: true, agent: config.llm.apiKey ? "llm" : "rules" }));
  app.all("/mcp", (req, res) => handleMcp(ctx, req, res));

  // ---- auth and profile ----
  app.get("/api/cities", (_req, res) => void res.json(ctx.auth.cities().map((c) => c.city)));
  app.post("/api/auth/signup", limited, (req, res) => void res.status(201).json(ctx.auth.signup(signupSchema.parse(req.body))));
  app.post("/api/auth/login", limited, (req, res) => {
    const body = z.object({ email: z.string(), password: z.string() }).parse(req.body);
    res.json(ctx.auth.login(body.email, body.password));
  });
  app.post("/api/auth/logout", (req, res) => {
    user(req);
    ctx.auth.revoke(req.headers.authorization!.split(" ")[1]);
    res.status(204).end();
  });
  app.get("/api/me", (req, res) => void res.json(user(req)));
  app.put("/api/me", (req, res) => void res.json(ctx.auth.updateProfile(user(req).id, profileSchema.partial().strict().parse(req.body))));

  /** Contract used by the automated tests: a fresh user with the given profile and its bearer token. */
  app.post("/api/eval/token", (req, res) => {
    if (!config.evalTokenEnabled) throw new AppError("NOT_FOUND", "Disabled", 404);
    const p = evalProfile.parse(req.body);
    const id = randomBytes(8).toString("hex");
    const { token } = ctx.auth.signup({ ...p, name: "Eval User", address: "1 Test Street", email: `eval-${id}@eval.local`, password: randomBytes(18).toString("hex") });
    res.json({ token });
  });

  // ---- commerce API ----
  app.get("/api/restaurants", (req, res) => void res.json(ctx.catalog.search(user(req), searchQuery.parse(req.query))));
  app.get("/api/restaurants/:id/menu", (req, res) => void res.json(ctx.catalog.menu(user(req), req.params.id as string, {}, req.query.include_blocked === "true")));
  app.get("/api/cart", (req, res) => void res.json(ctx.carts.view(user(req))));
  app.post("/api/cart/items", (req, res) => {
    const body = z.object({ dish_id: z.string(), quantity: z.number().int().optional(), mode: z.enum(["add", "set"]).optional(), replace_cart: z.boolean().optional() }).parse(req.body);
    res.json(ctx.carts.add(user(req), body));
  });
  app.delete("/api/cart", (req, res) => {
    ctx.carts.clear(user(req).id);
    res.status(204).end();
  });
  app.post("/api/orders/preview", (req, res) => void res.json(ctx.orders.preview(user(req))));
  app.post("/api/orders", (req, res) => {
    const body = z.object({ confirmation_id: z.string(), confirm_high_value: z.boolean().optional() }).parse(req.body);
    const result = ctx.orders.place(user(req), body.confirmation_id, body.confirm_high_value);
    res.status(result.placed ? 201 : 202).json(result);
  });
  app.get("/api/orders", (req, res) => void res.json(ctx.orders.list(user(req).id)));
  app.get("/api/orders/:id", (req, res) => void res.json(ctx.orders.get(user(req).id, req.params.id as string)));
  app.post("/api/orders/:id/cancel", (req, res) => void res.json(ctx.orders.cancel(user(req).id, req.params.id as string)));

  /** Live order updates (server-sent events). */
  app.get("/api/events", (req, res) => {
    const me = user(req);
    const send = sse(res);
    const listener = (order: unknown) => send({ type: "order", order });
    ctx.orders.events.on(me.id, listener);
    const beat = setInterval(() => res.write(": ping\n\n"), 25_000);
    res.on("close", () => {
      clearInterval(beat);
      ctx.orders.events.off(me.id, listener);
    });
  });

  // ---- Genie ----
  app.get("/api/chat/suggestion", (req, res) => void res.json(genie.suggestion(user(req))));
  app.post("/api/chat/reset", (req, res) => {
    genie.reset(user(req).id);
    res.status(204).end();
  });
  app.post("/api/chat", async (req, res) => {
    const me = user(req);
    const { message } = z.object({ message: z.string().trim().min(1).max(500) }).parse(req.body);
    const send = sse(res);
    await genie.chat(me, req.headers.authorization!.split(" ")[1], message, send);
    res.end();
  });

  // ---- group orders ----
  app.post("/api/group", (req, res) => void res.json(ctx.groups.create(user(req))));
  app.get("/api/group/:code", limited, (req, res) => {
    const q = z.object({ diet: z.enum(DIETS).optional(), allergens: z.string().optional() }).parse(req.query);
    res.json(ctx.groups.view(req.params.code as string, q.diet, q.allergens?.split(",")));
  });
  app.post("/api/group/:code/items", limited, (req, res) => {
    const body = z.object({
      name: z.string().trim().min(1).max(30), dish_id: z.string(), quantity: z.number().int().min(1).max(10),
      diet: z.enum(DIETS).optional(), allergens: z.array(z.string()).max(10).optional(),
    }).parse(req.body);
    res.json(ctx.groups.add(req.params.code as string, body));
  });

  app.use(express.static(fileURLToPath(new URL("../web/", import.meta.url))));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) return void res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    if (err instanceof z.ZodError)
      return void res.status(400).json({ error: { code: "BAD_REQUEST", message: err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") } });
    if ((err as { type?: string }).type === "entity.parse.failed") return void res.status(400).json({ error: { code: "BAD_REQUEST", message: "Invalid JSON" } });
    console.error(err);
    res.status(500).json({ error: { code: "INTERNAL", message: "Something went wrong" } });
  });

  let server: Server | undefined;
  let simulator: NodeJS.Timeout | undefined;
  return {
    ctx,
    async listen(listenPort = config.port): Promise<string> {
      await new Promise<void>((resolve, reject) => {
        server = app.listen(listenPort, () => resolve());
        server.once("error", reject);
      });
      port = (server!.address() as AddressInfo).port;
      simulator = setInterval(() => ctx.orders.tick(), 1000);
      return `http://127.0.0.1:${port}`;
    },
    async close(): Promise<void> {
      clearInterval(simulator);
      server?.closeAllConnections();
      await new Promise((r) => (server ? server.close(r) : r(null)));
      ctx.db.close();
    },
  };
}
