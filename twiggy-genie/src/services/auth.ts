import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { Config } from "../config.ts";
import type { DB } from "../db.ts";
import { AppError } from "../errors.ts";
import { DIETS, normaliseAllergens, type Constraints, type Diet } from "../domain/guardrails.ts";
import { distanceKm } from "../domain/delivery.ts";

export interface User {
  id: string;
  email: string;
  name: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: Diet;
  allergens: string[];
  budget: number;
}

export const profileSchema = z.object({
  name: z.string().trim().min(1).max(60),
  city: z.string().trim().min(1),
  address: z.string().trim().min(1).max(200),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  diet: z.enum(DIETS),
  allergens: z.array(z.string().max(30)).max(20),
  budget: z.number().int().positive().max(100_000),
});
export const signupSchema = profileSchema.extend({ email: z.string().email(), password: z.string().min(8).max(100) });

const TOKEN_TTL_MS = 30 * 24 * 3600 * 1000;
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

function hashPassword(password: string, salt = randomBytes(16).toString("hex")): string {
  return `${salt}:${scryptSync(password, salt, 32).toString("hex")}`;
}

export const userConstraints = (u: User): Constraints => ({ diet: u.diet, allergens: u.allergens });

export class AuthService {
  constructor(private db: DB, private config: Config) {}

  cities(): { city: string; lat: number; lng: number }[] {
    return this.db.prepare("SELECT city, AVG(lat) AS lat, AVG(lng) AS lng FROM restaurants GROUP BY city ORDER BY city").all() as never;
  }

  /** Resolves the city name and delivery point; defaults to the city centre. */
  private locate(city: string, lat?: number, lng?: number) {
    const aliases: Record<string, string> = { bangalore: "bengaluru", bombay: "mumbai", madras: "chennai", "new delhi": "delhi" };
    const wanted = aliases[city.toLowerCase()] ?? city.toLowerCase();
    const found = this.cities().find((c) => c.city.toLowerCase() === wanted);
    if (!found) throw new AppError("UNSUPPORTED_CITY", `Twiggy delivers in: ${this.cities().map((c) => c.city).join(", ")}`);
    if (lat === undefined || lng === undefined) return found;
    if (distanceKm({ lat, lng }, found) > 60) throw new AppError("ADDRESS_OUT_OF_CITY", `That location is not in ${found.city}`);
    return { city: found.city, lat, lng };
  }

  signup(input: z.infer<typeof signupSchema>): { token: string; user: User } {
    const email = input.email.toLowerCase();
    if (this.db.prepare("SELECT 1 FROM users WHERE email = ?").get(email))
      throw new AppError("EMAIL_TAKEN", "An account with this email already exists", 409);
    const at = this.locate(input.city, input.lat, input.lng);
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO users VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(id, email, hashPassword(input.password), input.name, at.city, input.address, at.lat, at.lng, input.diet,
        JSON.stringify(normaliseAllergens(input.allergens)), input.budget, this.config.now());
    return { token: this.issueToken(id), user: this.getUser(id) };
  }

  login(email: string, password: string): { token: string; user: User } {
    const row = this.db.prepare("SELECT id, password_hash FROM users WHERE email = ?").get(email.toLowerCase()) as
      | { id: string; password_hash: string }
      | undefined;
    // Hash even for unknown emails so timing does not reveal which accounts exist.
    const stored = row?.password_hash ?? hashPassword("not-a-real-password");
    const ok = timingSafeEqual(Buffer.from(hashPassword(password, stored.split(":")[0])), Buffer.from(stored));
    if (!row || !ok) throw new AppError("BAD_CREDENTIALS", "Wrong email or password", 401);
    return { token: this.issueToken(row.id), user: this.getUser(row.id) };
  }

  issueToken(userId: string): string {
    const token = `tw_${randomBytes(32).toString("base64url")}`;
    this.db.prepare("INSERT INTO tokens VALUES (?,?,?)").run(sha256(token), userId, this.config.now() + TOKEN_TTL_MS);
    return token;
  }

  revoke(token: string): void {
    this.db.prepare("DELETE FROM tokens WHERE token_hash = ?").run(sha256(token));
  }

  authenticate(header: string | undefined): User {
    const token = header?.match(/^Bearer\s+(\S+)$/i)?.[1];
    const row = token
      ? (this.db.prepare("SELECT user_id, expires_at FROM tokens WHERE token_hash = ?").get(sha256(token)) as
          | { user_id: string; expires_at: number }
          | undefined)
      : undefined;
    if (!row || row.expires_at < this.config.now()) throw new AppError("UNAUTHORIZED", "Missing or invalid bearer token", 401);
    return this.getUser(row.user_id);
  }

  getUser(id: string): User {
    const r = this.db.prepare("SELECT * FROM users WHERE id = ?").get(id) as Record<string, never>;
    const { password_hash: _hash, created_at: _created, ...rest } = r;
    return { ...(rest as unknown as User), allergens: JSON.parse(r.allergens) };
  }

  updateProfile(userId: string, patch: Partial<z.infer<typeof profileSchema>>): User {
    const current = this.getUser(userId);
    const next = { ...current, ...patch };
    const moved = patch.city !== undefined && patch.city !== current.city;
    const at = this.locate(next.city, patch.lat ?? (moved ? undefined : current.lat), patch.lng ?? (moved ? undefined : current.lng));
    this.db
      .prepare("UPDATE users SET name=?, city=?, address=?, lat=?, lng=?, diet=?, allergens=?, budget=? WHERE id=?")
      .run(next.name, at.city, next.address, at.lat, at.lng, next.diet, JSON.stringify(normaliseAllergens(next.allergens)), next.budget, userId);
    return this.getUser(userId);
  }
}
