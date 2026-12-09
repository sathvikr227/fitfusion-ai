// Daily and per-meal calorie targets for Stage 2 (meal recommendations).
//
// Standard, published formulas — no model:
//   BMR   Mifflin–St Jeor (Mifflin et al., Am J Clin Nutr 1990)
//         men   10·kg + 6.25·cm − 5·age + 5
//         women 10·kg + 6.25·cm − 5·age − 161
//   TDEE  BMR × activity factor (1.2 sedentary … 1.9 extremely active)
//   goal  weight loss −20%, muscle gain +10%, otherwise maintenance
//
// The activity factor already includes planned exercise, so logged workouts are
// not added on top.

export type MealSlot = "breakfast" | "lunch" | "dinner" | "snack" | "side"

/** role "side" = a side dish served with the main of the same label. */
export type MealTarget = { slot: MealSlot; label: string; kcal_target: number; min_protein_g: number; role?: "main" | "side" }

export type CalorieTargets = {
  bmr: number
  tdee: number
  daily: number
  goalAdjustment: number
  activityFactor: number
  meals: MealTarget[]
}

const ACTIVITY_FACTORS: Record<string, number> = {
  sedentary: 1.2,
  lightly_active: 1.375,
  light: 1.375,
  moderately_active: 1.55,
  moderate: 1.55,
  very_active: 1.725,
  active: 1.725,
  extremely_active: 1.9,
  athlete: 1.9,
}

// Share of the day's calories per meal, in eating order, for 3-6 meals a day.
// Four meals (the default) keeps the original 25/35/30/10 split.
type SlotShare = { slot: MealSlot; label: string; share: number }
const MEAL_LAYOUTS: Record<number, SlotShare[]> = {
  3: [
    { slot: "breakfast", label: "Breakfast", share: 0.3 },
    { slot: "lunch", label: "Lunch", share: 0.4 },
    { slot: "dinner", label: "Dinner", share: 0.3 },
  ],
  4: [
    { slot: "breakfast", label: "Breakfast", share: 0.25 },
    { slot: "lunch", label: "Lunch", share: 0.35 },
    { slot: "dinner", label: "Dinner", share: 0.3 },
    { slot: "snack", label: "Snack", share: 0.1 },
  ],
  5: [
    { slot: "breakfast", label: "Breakfast", share: 0.25 },
    { slot: "snack", label: "Morning Snack", share: 0.1 },
    { slot: "lunch", label: "Lunch", share: 0.3 },
    { slot: "snack", label: "Afternoon Snack", share: 0.1 },
    { slot: "dinner", label: "Dinner", share: 0.25 },
  ],
  6: [
    { slot: "breakfast", label: "Breakfast", share: 0.2 },
    { slot: "snack", label: "Morning Snack", share: 0.1 },
    { slot: "lunch", label: "Lunch", share: 0.25 },
    { slot: "snack", label: "Afternoon Snack", share: 0.1 },
    { slot: "dinner", label: "Dinner", share: 0.25 },
    { slot: "snack", label: "Evening Snack", share: 0.1 },
  ],
}

export const MIN_MEALS_PER_DAY = 3
export const MAX_MEALS_PER_DAY = 6

/** 3-6, defaulting to 4 for anything missing or out of range. */
export function clampMealsPerDay(value: unknown): number {
  const n = Math.round(Number(value))
  if (!Number.isFinite(n) || n < MIN_MEALS_PER_DAY || n > MAX_MEALS_PER_DAY) return 4
  return n
}

// Protein floors (g per meal) for a muscle-gain goal; other goals have none.
const MUSCLE_GAIN_PROTEIN: Record<MealSlot, number> = { breakfast: 15, lunch: 25, dinner: 25, snack: 0, side: 0 }

// Lunch and dinner are a main plus a side (biryani + raita, pasta + salad).
const SIDE_SHARE = 0.25

// Never plan below these daily intakes without clinical supervision.
const DAILY_FLOOR = { male: 1500, female: 1200, unknown: 1350 }

function key(value: unknown) {
  return String(value ?? "").trim().toLowerCase().replace(/[-\s]+/g, "_")
}

function sexOf(gender: unknown): "male" | "female" | "unknown" {
  const g = key(gender)
  if (["male", "m", "man"].includes(g)) return "male"
  if (["female", "f", "woman"].includes(g)) return "female"
  return "unknown"
}

function goalAdjustmentFor(goal: unknown) {
  const g = key(goal)
  if (/(loss|lose|fat|cut|slim)/.test(g)) return -0.2
  if (/(gain|muscle|bulk|mass)/.test(g)) return 0.1
  return 0
}

/**
 * Returns null when age, height or weight is missing — the caller then skips
 * meal recommendations instead of planning around guessed body stats.
 */
export function calorieTargets(input: {
  age: number | null
  heightCm: number | null
  weightKg: number | null
  gender: unknown
  activityLevel: unknown
  goal: unknown
  mealsPerDay?: number
  /** Split lunch and dinner into a main and a side dish. */
  withSides?: boolean
}): CalorieTargets | null {
  const { age, heightCm, weightKg } = input
  if (!age || !heightCm || !weightKg) return null

  const sex = sexOf(input.gender)
  const sexConstant = sex === "male" ? 5 : sex === "female" ? -161 : -78
  const bmr = 10 * weightKg + 6.25 * heightCm - 5 * age + sexConstant

  const activityFactor = ACTIVITY_FACTORS[key(input.activityLevel)] ?? 1.375
  const tdee = bmr * activityFactor
  const goalAdjustment = goalAdjustmentFor(input.goal)
  const daily = Math.max(DAILY_FLOOR[sex], Math.round(tdee * (1 + goalAdjustment)))

  const muscleGain = goalAdjustment > 0
  const layout = MEAL_LAYOUTS[clampMealsPerDay(input.mealsPerDay ?? 4)]
  const meals: MealTarget[] = layout.flatMap(({ slot, label, share }): MealTarget[] => {
    const kcal = Math.round(daily * share)
    // Protein floors are per meal; with only three meals each carries more.
    const protein = muscleGain ? Math.round(MUSCLE_GAIN_PROTEIN[slot] * (layout.length === 3 ? 1.2 : 1)) : 0
    if (!input.withSides || (slot !== "lunch" && slot !== "dinner")) {
      return [{ slot, label, kcal_target: kcal, min_protein_g: protein, role: "main" as const }]
    }
    const side = Math.round(kcal * SIDE_SHARE)
    return [
      { slot, label, kcal_target: kcal - side, min_protein_g: protein, role: "main" as const },
      { slot: "side" as const, label, kcal_target: side, min_protein_g: 0, role: "side" as const },
    ]
  })

  return {
    bmr: Math.round(bmr),
    tdee: Math.round(tdee),
    daily,
    goalAdjustment,
    activityFactor,
    meals,
  }
}
