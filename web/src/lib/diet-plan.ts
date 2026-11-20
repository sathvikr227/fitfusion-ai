// Weekly diet plan helpers, shared by API routes and pages.
//
// Plans written before 2026-11-20 have one day of meals (`diet_plan.meals`)
// that repeats all week. Newer plans add `diet_plan.days`: seven days, each
// with its own meals, so the week has variety. `diet_plan.meals` is still
// written (Monday's meals) so older readers keep working.

export const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const

export type DietItem = {
  food: string
  calories: number | null
  protein?: number | null
  carbs?: number | null
  fat?: number | null
  sugar?: number | null
  sodium_mg?: number | null
  ingredients?: string[]
  cuisine?: string | null
  /** "side" for a side dish served with the main. */
  role?: "main" | "side"
  recipe_id?: number
  minutes?: number | null
}

export type Macros = { protein: number; carbs: number; fat: number; known: boolean }

/** Protein/carbs/fat grams for a list of meals; `known` is false when any item lacks carbs/fat. */
export function macrosOf(meals: DietMeal[] | null | undefined): Macros {
  let protein = 0, carbs = 0, fat = 0, known = true
  for (const m of meals ?? []) {
    for (const i of m.items ?? []) {
      protein += num(i.protein)
      if (i.carbs == null || i.fat == null) known = false
      carbs += num(i.carbs)
      fat += num(i.fat)
    }
  }
  return { protein: Math.round(protein), carbs: Math.round(carbs), fat: Math.round(fat), known }
}

export type DietMeal = {
  name: string
  items: DietItem[]
  total_calories?: number | null
}

export type DietDay = {
  day: string
  meals: DietMeal[]
  daily_total_calories?: number | null
}

type DietPlanLike = {
  meals?: DietMeal[]
  days?: DietDay[]
  daily_total_calories?: number | null
}

// Plans come from jsonb and from several page-local types; accept anything.
type PlanLike = unknown

function dietOf(plan: PlanLike): DietPlanLike | null {
  const parsed = typeof plan === "string" ? safeParse(plan) : plan
  const diet = (parsed as { diet_plan?: unknown } | null)?.diet_plan
  return diet && typeof diet === "object" ? (diet as DietPlanLike) : null
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** Monday = 0 … Sunday = 6, for a Date or a YYYY-MM-DD string (read as a local date). */
export function weekdayIndex(date: Date | string = new Date()): number {
  const d = typeof date === "string" ? new Date(`${date.slice(0, 10)}T12:00:00`) : date
  const js = d.getDay()
  return js === 0 ? 6 : js - 1
}

function num(value: unknown) {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

export function mealTotal(meal: DietMeal | null | undefined) {
  if (!meal) return 0
  if (typeof meal.total_calories === "number") return meal.total_calories
  return (meal.items ?? []).reduce((s, i) => s + num(i?.calories), 0)
}

export function dayTotal(meals: DietMeal[] | null | undefined) {
  return (meals ?? []).reduce((s, m) => s + mealTotal(m), 0)
}

/**
 * Seven days of meals. A plan with `days` returns them in Monday-first order;
 * an older one-day plan repeats its meals for every day.
 */
export function dietDays(plan: PlanLike): DietDay[] {
  const diet = dietOf(plan)
  const days = Array.isArray(diet?.days) ? diet!.days!.filter((d) => Array.isArray(d?.meals)) : []
  if (days.length > 0) {
    return WEEKDAYS.map((name, i) => {
      const match = days.find((d) => String(d.day ?? "").trim().toLowerCase() === name.toLowerCase()) ?? days[i % days.length]
      return { day: name, meals: match.meals, daily_total_calories: match.daily_total_calories ?? dayTotal(match.meals) }
    })
  }
  const meals = Array.isArray(diet?.meals) ? diet!.meals! : []
  return WEEKDAYS.map((name) => ({ day: name, meals, daily_total_calories: diet?.daily_total_calories ?? dayTotal(meals) }))
}

/** True when the plan has a different menu per day. */
export function hasWeeklyMeals(plan: PlanLike) {
  const days = dietOf(plan)?.days
  return Array.isArray(days) && days.length > 1
}

/** The meals planned for a given date (today by default). */
export function mealsForDate(plan: PlanLike, date: Date | string = new Date()): DietMeal[] {
  return dietDays(plan)[weekdayIndex(date)]?.meals ?? []
}

/** Average daily calories across the week. */
export function averageDailyCalories(plan: PlanLike) {
  const days = dietDays(plan)
  if (days.length === 0) return 0
  return Math.round(days.reduce((s, d) => s + num(d.daily_total_calories ?? dayTotal(d.meals)), 0) / days.length)
}
