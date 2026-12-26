// Deterministic reading of a user message. Used to enforce stated rules in code
// (both agent modes) and to drive the offline planner.
import { ALLERGEN_WORDS, normaliseAllergens, type Diet } from "../domain/guardrails.ts";
import type { Category } from "../domain/categories.ts";
import { words } from "../services/catalog.ts";

export type Action =
  | "affirm" | "deny" | "greet" | "show_cart" | "track" | "cancel" | "usual"
  | "remove" | "swap" | "set_quantity" | "add" | "order";

export interface Utterance {
  action: Action;
  hinglish: boolean;
  diet?: Diet;
  allergens: string[];
  maxTotal?: number;
  maxEta?: number;
  quantity?: number;
  /** Index of an offered option ("the second one"). */
  pick?: number;
  dishTerms: string[];
  category?: Category;
  cuisine?: string;
  spice?: "hot" | "mild";
  restaurant?: string;
  /** True if nothing in the message says what kind of food is wanted. */
  vague: boolean;
}

const NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  ek: 1, do: 2, teen: 3, char: 4, paanch: 5,
};
const NUM = `(\\d{1,3}|${Object.keys(NUMBERS).join("|")})`;
const toNumber = (s: string) => NUMBERS[s] ?? Number(s);

const DISH_WORDS = new Set(words(
  "aloo paratha bhel puri butter chicken chettinad kathi roll chilli paneer chocolate brownie chole bhature crab masala dabeli dal makhani egg biryani fried rice fish fry fruit custard grilled bowl gulab jamun hyderabadi idli sambar jeera kadai kung pao lemon medu vada millet khichdi mutton mysore dosa pani pav bhaji peanut chikki prawn curry quinoa salad rasmalai rava upma rogan josh schezwan sprouts chaat tikka dum hakka noodles manchurian thali",
));

const AFFIRM = new Set("yes y yeah yep yup ok okay sure confirm confirmed haan han ha haa ji theek thik hai kar do karo de please go ahead place order it the".split(" "));
const AFFIRM_STARTERS = /^(yes|y|yeah|yep|yup|ok|okay|sure|confirm|confirmed|haan|han|ha|haa|go ahead|place|order it|kar do|theek hai)\b/;

export function understand(text: string): Utterance {
  let t = ` ${text.toLowerCase().replace(/[’]/g, "'").replace(/\s+/g, " ").trim()} `;
  const hinglish = /\b(haan|nahi|nahin|chahiye|khana|karo|kardo|kar do|wala|mujhe|mera|meri|teekha|bina|andar|kuch|bhai|mangao|bhejo|dikhao|hatao|jaldi|meetha|dedo)\b/.test(t);

  // Allergies first, then cut them out so "no peanuts" is not read as a dish.
  const allergyAlt = [...ALLERGEN_WORDS].sort((a, b) => b.length - a.length).join("|");
  const item = `(?:${allergyAlt})s?`;
  const list = `${item}(?:\\s*(?:,|and|or|&|aur)\\s*${item})*`;
  const found: string[] = [];
  const patterns = [
    new RegExp(`(?:\\bno|\\bwithout|allergic to|allergy to|\\bavoid|\\bbina|i can'?t (?:eat|have))\\s+(${list})\\b`, "g"),
    new RegExp(`\\b(${list})(?:[\\s-]+free|\\s+allerg(?:y|ic)|\\s+(?:nahi|nahin|mat)\\b)`, "g"),
  ];
  for (const p of patterns)
    t = t.replace(p, (_m, group: string) => {
      found.push(...group.split(/\s*(?:,|\band\b|\bor\b|&|\baur\b)\s*/));
      return " ";
    });
  const allergens = normaliseAllergens(found);

  let maxEta: number | undefined;
  t = t.replace(/(?:\b(?:in|within|under|less than)\s+)?\b(\d{1,3})\s*(?:min(?:ute)?s?|mins)\b(?:\s*(?:me|mein|ke andar))?/g, (_m, n) => {
    maxEta = Number(n);
    return " ";
  });
  let maxTotal: number | undefined;
  t = t.replace(/(?:\b(?:under|below|less than|within|upto|up to|max(?:imum)?|budget(?: of| is)?|limit(?: to| of| is)?)\s*(?:₹|rs\.?\s*|inr\s*)?(\d{2,6})|(?:₹|rs\.?\s*)?(\d{2,6})\s*(?:rs|rupees|rupaye)?\s*(?:se kam|ke andar|tak))/g, (_m, a, b) => {
    maxTotal = Number(a ?? b);
    return " ";
  });

  let diet: Diet | undefined;
  if (/\bjain\b/.test(t)) diet = "jain";
  else if (/\b(vegetarian|veg|shakahari)\b/.test(t) && !/\bnon[\s-]?veg/.test(t)) diet = "veg";
  else if (/\beggetarian\b/.test(t)) diet = "eggetarian";

  let spice: Utterance["spice"];
  if (/\b(less spicy|not (too |so )?spicy|mild|kam teekh?a|kam spicy|no spice)\b/.test(t)) spice = "mild";
  else if (/\b(spicy|teekha|teekh|chatpata|hot and spicy)\b/.test(t)) spice = "hot";

  let category: Category | undefined;
  if (/\b(dessert|sweet|meetha|mithai)s?\b/.test(t)) category = "dessert";
  else if (/\bchinese\b/.test(t)) category = "chinese";
  else if (/\b(light|healthy|halka)\b/.test(t)) category = "light";
  else if (/\b(lunch|dinner|meal|khana)\b/.test(t)) category = "main";
  const cuisine = t.match(/\b(south indian|north indian|biryani|seafood|street food|healthy)\s+(?:food|cuisine|restaurant)/)?.[1];

  const restaurant = text.match(/\bfrom\s+([A-Z][\w']*(?:\s+[A-Z][\w']*)*\s+\d{1,3})\b/)?.[1]
    ?? t.match(/\bfrom\s+((?:[a-z]+\s){1,3}\d{1,3})\b/)?.[1];
  if (restaurant) t = t.replace(restaurant.toLowerCase(), " ");

  let quantity: number | undefined;
  const q =
    t.match(new RegExp(`\\b(?:make (?:it|that)|i want|order|get|add|for)\\s+${NUM}\\b`)) ??
    t.match(new RegExp(`\\b${NUM}\\s+(?:x\\s+|plates?\\s+)?(?=${[...DISH_WORDS].join("|")})`)) ??
    t.match(new RegExp(`\\b${NUM}\\s+(?:kar ?do|karo|plates?|people|log|logon|of (?:them|these|it))\\b`)) ??
    t.trim().match(/^(\d{1,2})(?:\s+[a-z]+){0,2}$/);
  if (q) quantity = toNumber(q[1]);

  const ORDINALS = [/\b(first|1st|pehla|pehli)\b/, /\b(second|2nd|doosra|dusra|doosri)\b/, /\b(third|3rd|teesra|tisra)\b/];
  const found_ = ORDINALS.findIndex((p) => p.test(t));
  const pick = found_ === -1 ? undefined : found_;

  const dishTerms = words(t).filter((w) => DISH_WORDS.has(w));
  const bare = t.replace(/[^a-z\s]/g, " ").trim().replace(/\s+/g, " ");

  let action: Action = "order";
  const tokens = bare.split(" ");
  if (bare && AFFIRM_STARTERS.test(bare) && tokens.every((w) => AFFIRM.has(w)) && !maxTotal && !allergens.length && quantity === undefined) action = "affirm";
  else if (/^(no|nope|nahi|nahin|no thanks|not now|stop|rehne do|mat karo|nahi chahiye|cancel it|don'?t order)$/.test(bare)) action = "deny";
  else if (/^(hi|hello|hey|namaste|yo|good (morning|evening|afternoon))( genie)?$/.test(bare)) action = "greet";
  else if (/\b(cancel)\b/.test(t)) action = "cancel";
  else if (/\b(track|where is|where's|order status|status of|kahan|kaha hai|kab aayega|kab tak)\b/.test(t)) action = "track";
  else if (/\b(usual|last order|same as last|reorder|pichla|wahi)\b/.test(t)) action = "usual";
  else if (/\b(show|view|what'?s in|dikhao)\b.*\bcart\b|^cart$/.test(t.trim())) action = "show_cart";
  else if (/\b(swap|replace|instead of|change the|badal)\b/.test(t)) action = "swap";
  else if (/\b(remove|delete|hata|hatao|drop the)\b/.test(t)) action = "remove";
  else if (/\b(make (it|that|them)|kar ?do|quantity)\b/.test(t) && quantity !== undefined) action = "set_quantity";
  else if (/\b(add|also|aur|extra|one more)\b/.test(t)) action = "add";

  const vague = !dishTerms.length && !category && !cuisine && !spice && !restaurant && !diet && !allergens.length && !maxTotal && !maxEta;
  return { action, hinglish, diet, allergens, maxTotal, maxEta, quantity, pick, dishTerms, category, cuisine, spice, restaurant, vague };
}
