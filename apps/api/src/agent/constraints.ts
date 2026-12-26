import type { SessionConstraints } from "@/db/schema";
import { normalizeAllergens } from "@/lib/domain";

const AFFIRMATIVE_RE =
  /^\s*(yes|y|yeah|yep|yup|sure|ok|okay|confirm|confirmed|place it|place the order|go ahead|proceed|do it|haan|haan ji|ha|han|ji|bilkul|pakka|theek hai|done)[.!\s]*$/i;

export function isClearConfirmation(text: string): boolean {
  return AFFIRMATIVE_RE.test(text.trim());
}

const ALLERGEN_PATTERNS: { allergen: string; regex: RegExp }[] = [
  {
    allergen: "peanut",
    regex: /\b(no|without|avoid|allergic to|allergy to|free of)\s+(?:any\s+)?peanuts?\b|\bpeanut[- ]free\b/i,
  },
  {
    allergen: "tree_nut",
    regex: /\b(no|without|avoid|allergic to|allergy to|free of)\s+(?:any\s+)?(tree[- ]?nuts?|nuts|cashews?|almonds?|pistachios?|walnuts?)\b|\b(?:tree[- ]?)?nut[- ]free\b/i,
  },
  {
    allergen: "dairy",
    regex: /\b(no|without|avoid|allergic to|allergy to|free of)\s+(?:any\s+)?(dairy|milk|cheese|paneer|lactose)\b|\bdairy[- ]free\b/i,
  },
  {
    allergen: "gluten",
    regex: /\b(no|without|avoid|allergic to|allergy to|free of)\s+(?:any\s+)?gluten\b|\bgluten[- ]free\b/i,
  },
  {
    allergen: "soy",
    regex: /\b(no|without|avoid|allergic to|allergy to|free of)\s+(?:any\s+)?soy(a)?\b|\bsoy[- ]free\b/i,
  },
  {
    allergen: "shellfish",
    regex: /\b(no|without|avoid|allergic to|allergy to|free of)\s+(?:any\s+)?(shellfish|prawns?|shrimp|crab|lobster)\b|\bshellfish[- ]free\b/i,
  },
  {
    allergen: "egg",
    regex: /\b(no|without|avoid|allergic to|allergy to|free of)\s+(?:any\s+)?eggs?\b|\begg[- ]free\b/i,
  },
];

/**
 * Extracts explicit session-level constraints from user text.
 * Note: exclusions can only ADD restrictions, never remove profile ones.
 */
export function extractSessionConstraints(text: string): SessionConstraints {
  const excluded: string[] = [];
  for (const { allergen, regex } of ALLERGEN_PATTERNS) {
    if (regex.test(text)) {
      excluded.push(allergen);
    }
  }

  let maxTotal: number | undefined;
  const pricePatterns = [
    /\b(?:under|below|less than|within|max(?:imum)?|up to|at most)\s*(?:rs\.?|inr|₹)?\s*(\d{2,5})\b(?!\s*(?:min|mins|minutes?))/i,
    /\bbudget\s*(?:of|is|:)?\s*(?:rs\.?|inr|₹)?\s*(\d{2,5})\b/i,
    /(?:rs\.?|inr|₹)\s*(\d{2,5})\s*(?:max|or less|limit)?/i,
  ];
  for (const re of pricePatterns) {
    const m = re.exec(text);
    if (m) {
      const val = Number(m[1]);
      if (Number.isFinite(val) && val >= 20 && val <= 100_000) {
        maxTotal = maxTotal !== undefined ? Math.min(maxTotal, val) : val;
      }
    }
  }

  let maxEta: number | undefined;
  const etaPatterns = [
    /\b(?:in|within|under|arrives? in|delivers? in|max|less than)\s*(\d{1,3})\s*(?:min|mins|minutes?)\b/i,
    /\b(\d{1,3})\s*(?:min|mins|minutes?)\s*(?:or less|delivery|max)?\b/i,
  ];
  for (const re of etaPatterns) {
    const m = re.exec(text);
    if (m) {
      const val = Number(m[1]);
      if (Number.isFinite(val) && val >= 5 && val <= 180) {
        maxEta = maxEta !== undefined ? Math.min(maxEta, val) : val;
      }
    }
  }

  let maxSpice: number | undefined;
  let minSpice: number | undefined;
  if (/\b(less spicy|mild|not spicy|low spice|light spice|bland)\b/i.test(text)) {
    maxSpice = 2;
  } else if (/\b(spicy|hot|extra spicy|fiery)\b/i.test(text)) {
    minSpice = 3;
  }

  const normalized = normalizeAllergens(excluded);
  return {
    ...(normalized.length > 0 ? { extraExcludedAllergens: normalized } : {}),
    ...(maxTotal !== undefined ? { maxTotal } : {}),
    ...(maxEta !== undefined ? { maxEta } : {}),
    ...(maxSpice !== undefined ? { maxSpice } : {}),
    ...(minSpice !== undefined ? { minSpice } : {}),
  };
}
