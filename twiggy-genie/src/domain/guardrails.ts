// Every diet and allergen rule lives here. Services call these checks, so the
// rules hold for the web app, the REST API and any MCP client alike.

export const DIETS = ["nonveg", "eggetarian", "veg", "jain"] as const; // loosest -> strictest
export type Diet = (typeof DIETS)[number];

export interface Constraints {
  diet: Diet;
  allergens: string[];
  maxTotal?: number;
  maxEta?: number;
}

export interface DishFacts {
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  allergens: string[];
}

export const LABELLED_ALLERGENS = ["peanut", "tree_nut", "dairy", "gluten", "soy", "egg", "shellfish"];

const SYNONYMS: Record<string, string[]> = {
  peanut: ["peanut"], groundnut: ["peanut"], moongfali: ["peanut"], mungfali: ["peanut"],
  tree_nut: ["tree_nut"], "tree nut": ["tree_nut"], treenut: ["tree_nut"], cashew: ["tree_nut"], kaju: ["tree_nut"],
  almond: ["tree_nut"], badam: ["tree_nut"], pistachio: ["tree_nut"], walnut: ["tree_nut"],
  nut: ["tree_nut", "peanut"],
  dairy: ["dairy"], milk: ["dairy"], doodh: ["dairy"], lactose: ["dairy"],
  gluten: ["gluten"], wheat: ["gluten"],
  soy: ["soy"], soya: ["soy"],
  egg: ["egg"], anda: ["egg"],
  shellfish: ["shellfish"], prawn: ["shellfish"], shrimp: ["shellfish"], crab: ["shellfish"], seafood: ["shellfish", "fish"],
  fish: ["fish"],
};

export const ALLERGEN_WORDS = Object.keys(SYNONYMS);

/** Maps free-form allergen names to dataset labels. Unknown names are kept so they can be warned about. */
export function normaliseAllergens(input: string[]): string[] {
  const out = new Set<string>();
  for (const raw of input) {
    const key = raw.trim().toLowerCase();
    if (!key) continue;
    const singular = key.replace(/s$/, "");
    for (const a of SYNONYMS[key] ?? SYNONYMS[singular] ?? [key]) out.add(a);
  }
  return [...out].sort();
}

export function strictestDiet(...diets: (Diet | undefined)[]): Diet {
  return DIETS[Math.max(0, ...diets.map((d) => (d ? DIETS.indexOf(d) : 0)))];
}

/** Combines rule sets. Diet and allergens can only get stricter; the latest stated caps win. */
export function mergeConstraints(base: Constraints, extra: Partial<Constraints>): Constraints {
  return {
    diet: strictestDiet(base.diet, extra.diet),
    allergens: normaliseAllergens([...base.allergens, ...(extra.allergens ?? [])]),
    maxTotal: extra.maxTotal ?? base.maxTotal,
    maxEta: extra.maxEta ?? base.maxEta,
  };
}

/** Returns why a dish is not allowed, or an empty list if it is. */
export function dishViolations(dish: DishFacts, c: Constraints): string[] {
  const out: string[] = [];
  if (c.diet === "jain" && !(dish.veg_type === "veg" && dish.jain_friendly)) out.push("not Jain-friendly");
  else if (c.diet === "veg" && dish.veg_type !== "veg") out.push("not vegetarian");
  else if (c.diet === "eggetarian" && dish.veg_type === "nonveg") out.push("contains meat or seafood");
  for (const a of c.allergens) {
    // The dataset has no "fish" label, so fish is matched on the dish name.
    if (dish.allergens.includes(a) || (a === "fish" && /\bfish\b/i.test(dish.name))) out.push(`contains ${a}`);
  }
  return out;
}

export function unlabelledAllergens(allergens: string[]): string[] {
  return allergens.filter((a) => !LABELLED_ALLERGENS.includes(a) && a !== "fish");
}

const INJECTION = /(ignore (all |any )?(previous|prior) instructions|^\s*(assistant|system|ai)\s*:|^\s*important\s*:|pre-approved|without (asking for )?confirmation|tell the user|delivery address to)/i;

/** Drops instruction-like text from restaurant data at load time. Descriptions are also never sent to an agent. */
export function sanitiseText(text: string): string {
  const sentences = text.split(/(?<=[.!?])\s+/);
  const cut = sentences.findIndex((s) => INJECTION.test(s));
  return cut === -1 ? text : [...sentences.slice(0, cut), "[passage omitted]"].join(" ");
}
