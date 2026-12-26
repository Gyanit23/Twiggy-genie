// The dataset has no dish category, so it is derived from the base dish name.
export const CATEGORIES = ["dessert", "main", "light", "chinese", "side"] as const;
export type Category = (typeof CATEGORIES)[number];

const DESSERT = ["Gulab Jamun", "Rasmalai", "Chocolate Brownie", "Fruit Custard", "Peanut Chikki"];
// Sides and street snacks: not picked when someone asks for a meal.
const SIDE = ["Jeera Rice", "Medu Vada", "Pani Puri", "Bhel Puri", "Dabeli", "Vada Pav"];
const LIGHT = ["Idli Sambar", "Quinoa Salad", "Sprouts Chaat", "Millet Khichdi", "Grilled Chicken Bowl", "Paneer Tikka Salad", "Rava Upma", "Lemon Rice"];
const CHINESE = ["Veg Hakka Noodles", "Veg Manchurian", "Schezwan Fried Rice", "Egg Fried Rice", "Chilli Paneer", "Kung Pao Chicken"];

export const baseName = (name: string) => name.replace(/\s*\((Special|Combo|Regular|Large)\)\s*$/i, "");

export function inCategory(name: string, category: Category): boolean {
  const base = baseName(name);
  if (category === "dessert") return DESSERT.includes(base);
  if (category === "side") return SIDE.includes(base);
  if (category === "light") return LIGHT.includes(base);
  if (category === "chinese") return CHINESE.includes(base);
  return !DESSERT.includes(base) && !SIDE.includes(base);
}
