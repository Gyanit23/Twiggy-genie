import type { Constraints } from "../domain/guardrails.ts";
import type { Cart } from "../services/cart.ts";
import type { User } from "../services/auth.ts";
import type { Order } from "../services/orders.ts";

export type AgentEvent =
  | { type: "tool_call"; id: number; name: string; args: unknown }
  | { type: "tool_result"; id: number; name: string; ok: boolean; summary: string; ms: number }
  | { type: "text"; delta: string }
  | { type: "cart"; cart: Cart }
  | { type: "preview"; preview: Preview }
  | { type: "order"; order: Order }
  | { type: "error"; message: string }
  | { type: "done"; tool_calls: number; latency_ms: number; prompt_tokens: number; completion_tokens: number; cost_usd: number; mode: "llm" | "rules" };

export interface Preview {
  confirmation_id: string;
  expires_at: string;
  cart: Cart;
  delivery_address: string;
  requires_second_confirmation: boolean;
}

export interface Pending {
  confirmationId: string;
  total: number;
  secondStep: boolean;
}

export interface Session {
  /** Rules the user stated in this chat, on top of their profile. */
  stated: Partial<Constraints>;
  pending?: Pending;
  history: { role: "user" | "assistant"; content: string }[];
  askedClarification: boolean;
  /** A request waiting on the answer to a clarifying question. */
  openQuestion?: string;
  /** Alternatives offered last, so "the first one" can pick one. */
  options?: { dish_id: string; name: string }[];
  optionsQuantity?: number;
}

export type ToolResult<T = any> = { ok: true; data: T } | { ok: false; code: string; message: string };

export interface Turn {
  user: User;
  session: Session;
  text: string;
  usage: { prompt: number; completion: number };
  /** Calls an MCP tool with the session's rules applied by code. */
  call<T = any>(name: string, args?: Record<string, unknown>): Promise<ToolResult<T>>;
  say(text: string): void;
  /** Picks the Hinglish variant when the user writes Hinglish. */
  t(en: string, hi: string): string;
}
