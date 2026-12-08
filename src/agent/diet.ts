import type { Product } from '../consum.ts';
import { normalize } from '../match.ts';

interface DietRule { label: string; contains: RegExp; unlessAlso?: RegExp }

export const DIET_RULES: Record<string, DietRule> = {
  lactose_free: {
    label: 'lactose-free',
    contains: /\b(leche|queso|yogur|mantequilla|nata|requeson|cottage|batido|kefir)\b/,
    unlessAlso: /\b(sin lactosa|0 ?% lactosa|avena|soja|almendra|arroz|coco|vegetal)\b/,
  },
  vegetarian: {
    label: 'vegetarian',
    contains: /\b(pollo|pavo|cerdo|ternera|vacuno|carne|jamon|chorizo|salmon|atun|merluza|bacalao|gamba|lomo|pechuga|hamburguesa|salchicha|anchoa|sardina)\b/,
    unlessAlso: /\b(vegetal|vegana?|veggie|soja|tofu)\b/,
  },
  vegan: {
    label: 'vegan',
    contains: /\b(pollo|pavo|cerdo|ternera|vacuno|carne|jamon|chorizo|salmon|atun|merluza|bacalao|gamba|lomo|pechuga|huevos?|leche|queso|yogur|mantequilla|nata|miel|requeson)\b/,
    unlessAlso: /\b(vegetal|vegana?|veggie|soja|avena|almendra|tofu)\b/,
  },
  gluten_free: {
    label: 'gluten-free',
    contains: /\b(pan|pasta|galletas?|harina|cuscus|cebada|centeno|trigo|espagueti|macarron|bolleria|cereales)\b/,
    unlessAlso: /\b(sin gluten|gluten free)\b/,
  },
};

export const DIET_KEYS = Object.keys(DIET_RULES);

export function dietConflicts(p: Product, dietary: string[]): string[] {
  const text = normalize(`${p.name} ${p.description} ${p.category}`).replace(/\s+/g, ' ');
  return dietary.filter(d => {
    const rule = DIET_RULES[d];
    return rule && rule.contains.test(text) && !rule.unlessAlso?.test(text);
  }).map(d => DIET_RULES[d].label);
}
