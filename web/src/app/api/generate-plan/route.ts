import { NextResponse } from "next/server"
import Groq from "groq-sdk"
import { createClient } from "@supabase/supabase-js"

import { recommend, recommendExercises } from "../../../lib/ml-service"
import type { ExerciseFocus, ExerciseResponse, RecommendResponse } from "../../../lib/ml-service"
import { dietaryRestrictionsFromProfile, injuryListFromProfile } from "../../../lib/ml-service/profile"
import { likedRecipeIds } from "../../../lib/ml-service/meal-history"
import {
  INJURY_MUSCLE_KEYWORDS,
  applyInjuryAdjustments,
  painGroupsFromText,
} from "../../../lib/ml-service/injury-rules"
import { separateConsecutiveFocus } from "../../../lib/plan-structure"
import { calorieTargets, clampMealsPerDay, type CalorieTargets } from "../../../lib/meal-targets"
import { GROQ_MODEL } from "../../../lib/groq-model"
import { WEEKDAYS, dayTotal, type DietDay, type DietMeal } from "../../../lib/diet-plan"
import { buildWeeklyMenu, recipeTitle } from "../../../lib/weekly-menu"
import {
  enforceStrengthDay,
  exercisesPerSession,
  fitExerciseCount,
  focusOfDayType,
  isBodyweightStyle,
  type PlanExercise,
} from "../../../lib/workout-volume"
import { calculateWorkoutCalories, estimateExerciseDurationMinutes } from "../../../lib/calories"
import { exerciseTargetsGroup } from "../../../lib/ml-service/injury-rules"

export const runtime = "nodejs"

type JsonValue = Record<string, any>

function getSupabase() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY

  if (!supabaseUrl || !supabaseServiceRoleKey) {
    throw new Error("Supabase environment variables are missing")
  }

  return createClient(supabaseUrl, supabaseServiceRoleKey)
}

function getGroqClient() {
  const apiKey = process.env.GROQ_API_KEY
  if (!apiKey) {
    throw new Error("GROQ_API_KEY is missing")
  }

  return new Groq({ apiKey })
}

function safeJsonParse(text: string) {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function extractJson(text: string) {
  const cleaned = text
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")

  const firstBrace = cleaned.indexOf("{")
  const lastBrace = cleaned.lastIndexOf("}")

  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
    throw new Error("AI response does not contain valid JSON")
  }

  const jsonText = cleaned.slice(firstBrace, lastBrace + 1)
  const parsed = safeJsonParse(jsonText)

  if (!parsed || typeof parsed !== "object") {
    throw new Error("AI response JSON could not be parsed")
  }

  return parsed
}

function numOrNull(value: unknown) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function toNumber(value: unknown, fallback = 0) {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

function sumCalories(items: any[]) {
  return items.reduce((sum, item) => sum + (Number(item?.calories) || 0), 0)
}

function asText(value: unknown) {
  if (value === null || value === undefined) return ""
  if (typeof value === "string") return value.trim()
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function pickFirstDefined(profile: JsonValue, keys: string[]) {
  for (const key of keys) {
    const value = profile?.[key]
    if (value !== undefined && value !== null && String(value).trim() !== "") {
      return value
    }
  }
  return null
}

function parseHeightCm(raw: unknown) {
  if (raw === null || raw === undefined) return null

  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw > 3 ? raw : raw * 100
  }

  const text = String(raw).trim().toLowerCase()
  if (!text) return null

  if (text.includes("cm")) {
    const v = parseFloat(text)
    return Number.isFinite(v) ? v : null
  }

  if (text.includes("m") && !text.includes("cm")) {
    const v = parseFloat(text)
    return Number.isFinite(v) ? v * 100 : null
  }

  if (text.includes("'") || text.includes("ft")) {
    const feetMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:ft|feet|foot|')/i)
    const inchMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:in|inch|inches|")/i)

    const feet = feetMatch ? parseFloat(feetMatch[1]) : 0
    const inches = inchMatch ? parseFloat(inchMatch[1]) : 0

    if (Number.isFinite(feet) || Number.isFinite(inches)) {
      return feet * 30.48 + inches * 2.54
    }
  }

  const v = parseFloat(text)
  if (!Number.isFinite(v)) return null

  return v > 3 ? v : v * 100
}

function parseWeightKg(raw: unknown) {
  if (raw === null || raw === undefined) return null

  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw
  }

  const text = String(raw).trim().toLowerCase()
  if (!text) return null

  if (text.includes("lb")) {
    const v = parseFloat(text)
    return Number.isFinite(v) ? v * 0.45359237 : null
  }

  const v = parseFloat(text)
  return Number.isFinite(v) ? v : null
}

function normalizeGender(raw: unknown) {
  const text = String(raw ?? "").trim().toLowerCase()
  if (text === "female" || text === "f") return "female"
  if (text === "male" || text === "m") return "male"
  // "other", "non-binary", "unknown" — use average of male/female formulas
  return "other"
}

function getBMI(weightKg: number, heightCm: number) {
  const heightM = heightCm / 100
  if (!weightKg || !heightM) return null
  const bmi = weightKg / (heightM * heightM)
  return Number.isFinite(bmi) ? bmi : null
}

function estimateBodyFatPercent(bmi: number, age: number, gender: string) {
  if (!Number.isFinite(bmi) || !Number.isFinite(age)) return null

  const base = 1.2 * bmi + 0.23 * age - 16.2
  let adjusted: number
  if (gender === "female") adjusted = base + 10.8
  else if (gender === "other") adjusted = base + 5.4 // average of male and female offsets
  else adjusted = base // male
  return clamp(Number(adjusted.toFixed(1)), 3, 50)
}

function getStatusFromBMI(bmi: number) {
  if (!Number.isFinite(bmi)) return "Unknown"
  if (bmi < 18.5) return "Underweight"
  if (bmi < 25) return "Normal" // WHO category for BMI 18.5-24.9
  if (bmi < 30) return "Overweight"
  return "Obese"
}

function getTargetBMI(status: string, goal: string) {
  const g = goal.toLowerCase()

  if (status === "Underweight") {
    return g.includes("muscle") ? 22.0 : 21.0
  }

  if (status === "Normal") {
    if (g.includes("muscle")) return 23.5
    if (g.includes("fat") || g.includes("lose")) return 22.0
    return 22.5
  }

  if (status === "Overweight") {
    if (g.includes("fat") || g.includes("lose")) return 23.0
    if (g.includes("muscle")) return 24.0
    return 23.5
  }

  if (status === "Obese") {
    if (g.includes("fat") || g.includes("lose")) return 24.0
    if (g.includes("muscle")) return 25.0
    return 24.5
  }

  return 22.5
}

function getTargetBodyFatPercent(status: string, goal: string, gender: string) {
  const g = goal.toLowerCase()
  const isMale = gender === "male"

  if (isMale) {
    if (status === "Underweight") return 14
    if (status === "Normal") {
      if (g.includes("muscle")) return 13
      if (g.includes("fat") || g.includes("lose")) return 11
      return 12
    }
    if (status === "Overweight") {
      if (g.includes("fat") || g.includes("lose")) return 15
      if (g.includes("muscle")) return 16
      return 15
    }
    if (status === "Obese") {
      if (g.includes("fat") || g.includes("lose")) return 18
      if (g.includes("muscle")) return 19
      return 18
    }
    return 14
  }

  if (status === "Underweight") return 22
  if (status === "Normal") {
    if (g.includes("muscle")) return 21
    if (g.includes("fat") || g.includes("lose")) return 19
    return 20
  }
  if (status === "Overweight") {
    if (g.includes("fat") || g.includes("lose")) return 23
    if (g.includes("muscle")) return 24
    return 23
  }
  if (status === "Obese") {
    if (g.includes("fat") || g.includes("lose")) return 26
    if (g.includes("muscle")) return 27
    return 26
  }
  return 22
}

function getRestDays(profile: JsonValue, body: JsonValue) {
  const candidates = [
    body?.restDays,
    body?.rest_days,
    profile?.rest_days,
    profile?.days_off_per_week,
    profile?.rest_days_per_week,
    profile?.days_off,
    profile?.weekly_rest_days,
  ]

  for (const candidate of candidates) {
    const n = Number(candidate)
    if (Number.isFinite(n)) {
      return clamp(Math.trunc(n), 0, 6)
    }
  }

  return 1
}

function parseWorkoutMinutes(raw: unknown) {
  if (raw === null || raw === undefined) return null

  if (typeof raw === "number" && Number.isFinite(raw)) {
    return Math.max(0, Math.trunc(raw))
  }

  const text = String(raw).trim().toLowerCase()
  if (!text) return null

  const rangeMatch = text.match(/(\d+)\s*[-–]\s*(\d+)/)
  if (rangeMatch) {
    const a = parseInt(rangeMatch[1], 10)
    const b = parseInt(rangeMatch[2], 10)
    if (Number.isFinite(a) && Number.isFinite(b)) {
      return Math.round((a + b) / 2)
    }
  }

  const singleMatch = text.match(/(\d+)/)
  if (singleMatch) {
    return parseInt(singleMatch[1], 10)
  }

  return null
}

function getTrainingIntensity(profile: JsonValue) {
  const sleepHours = toNumber(
    pickFirstDefined(profile, ["sleep_hours", "sleepHours", "sleep", "sleep_time"]),
    0
  )
  const injuries = asText(
    pickFirstDefined(profile, ["injuries", "limitations", "injury", "physical_limitations"])
  ).toLowerCase()
  const workoutMinutes = parseWorkoutMinutes(
    pickFirstDefined(profile, ["workout_time", "daily_workout_time", "workoutDuration", "training_time"])
  )

  let intensity: "low" | "moderate" | "high" = "moderate"

  if (sleepHours > 0 && sleepHours < 6) intensity = "low"
  if (sleepHours >= 7) intensity = "high"

  if (injuries && injuries !== "no" && injuries !== "none" && injuries !== "na") {
    intensity = intensity === "high" ? "moderate" : "low"
  }

  if (workoutMinutes !== null && workoutMinutes <= 30) {
    intensity = "low"
  }

  return {
    intensity,
    sleepHours: sleepHours || null,
    workoutMinutes,
    injuries: injuries || "No",
  }
}

function calculateFitnessMetrics(profile: JsonValue) {
  const age = toNumber(profile?.age, 0)
  const gender = normalizeGender(profile?.gender ?? profile?.sex)
  const heightCm = parseHeightCm(profile?.height)
  const weightKg = parseWeightKg(profile?.weight)

  const bmi =
    heightCm && weightKg ? Number(getBMI(weightKg, heightCm)?.toFixed(1)) : null

  const estimatedBodyFatPercent =
    bmi !== null ? estimateBodyFatPercent(bmi, age, gender) : null

  const status = bmi !== null ? getStatusFromBMI(bmi) : "Unknown"

  const goal = String(profile?.goal ?? "").trim()

  const rawTargetBMI = bmi !== null ? getTargetBMI(status, goal) : null
  // If goal is fat loss, target BMI must not exceed current BMI
  const isLossFatGoal = goal.toLowerCase().includes("fat") || goal.toLowerCase().includes("lose") || goal.toLowerCase().includes("weight")
  const targetBMI = rawTargetBMI !== null
    ? Number((isLossFatGoal ? Math.min(rawTargetBMI, bmi!) : rawTargetBMI).toFixed(1))
    : null

  const targetBodyFatPercent = Number(
    getTargetBodyFatPercent(status, goal, gender).toFixed(1)
  )

  return {
    bmi,
    estimated_body_fat_percent: estimatedBodyFatPercent,
    target_bmi: targetBMI,
    target_body_fat_percent: targetBodyFatPercent,
    status,
  }
}

function isRestDay(day: any) {
  const type = String(day?.type ?? "").toLowerCase()
  const exercisesLength = Array.isArray(day?.exercises) ? day.exercises.length : 0
  const burn = Number(day?.estimated_calories_burned) || 0
  return type === "rest" || (exercisesLength === 0 && burn === 0)
}

function defaultWorkoutDay(dayLabel: string, index: number, intensity: "low" | "moderate" | "high") {
  const baseTemplates = [
    {
      type: "Push",
      exercises: [
        { name: "Push-ups", sets: 3, reps: 12 },
        { name: "Dumbbell Press", sets: 3, reps: 10 },
        { name: "Shoulder Press", sets: 3, reps: 10 },
      ],
      estimated_calories_burned: 300,
    },
    {
      type: "Pull",
      exercises: [
        { name: "Pull-ups", sets: 3, reps: 8 },
        { name: "Barbell Rows", sets: 4, reps: 8 },
        { name: "Biceps Curls", sets: 3, reps: 12 },
      ],
      estimated_calories_burned: 320,
    },
    {
      type: "Legs",
      exercises: [
        { name: "Squats", sets: 4, reps: 10 },
        { name: "Lunges", sets: 3, reps: 12 },
        { name: "Leg Press", sets: 3, reps: 10 },
      ],
      estimated_calories_burned: 350,
    },
    {
      type: "Upper Body",
      exercises: [
        { name: "Incline Dumbbell Press", sets: 3, reps: 10 },
        { name: "Lat Pulldown", sets: 3, reps: 10 },
        { name: "Lateral Raises", sets: 3, reps: 12 },
      ],
      estimated_calories_burned: 300,
    },
    {
      type: "Core",
      exercises: [
        { name: "Plank", sets: 3, reps: 60 },
        { name: "Crunches", sets: 3, reps: 20 },
        { name: "Leg Raises", sets: 3, reps: 15 },
      ],
      estimated_calories_burned: 250,
    },
    {
      type: "Cardio",
      exercises: [
        { name: "Treadmill Walk", sets: 1, reps: 20 },
        { name: "Cycling", sets: 1, reps: 20 },
        { name: "Jump Rope", sets: 1, reps: 10 },
      ],
      estimated_calories_burned: 280,
    },
    {
      type: "Full Body",
      exercises: [
        { name: "Burpees", sets: 3, reps: 12 },
        { name: "Goblet Squats", sets: 3, reps: 12 },
        { name: "Mountain Climbers", sets: 3, reps: 30 },
      ],
      estimated_calories_burned: 330,
    },
  ]

  const pick = baseTemplates[index % baseTemplates.length]

  const intensityMultiplier = intensity === "high" ? 1.15 : intensity === "low" ? 0.85 : 1

  return {
    day: dayLabel,
    type: pick.type,
    exercises: pick.exercises,
    estimated_calories_burned: Math.round(pick.estimated_calories_burned * intensityMultiplier),
  }
}

function normalizeMeal(meal: any, index: number) {
  if (Array.isArray(meal?.items)) {
    const items = meal.items.map((item: any) => ({
      food: String(item?.food ?? item?.name ?? "Food item"),
      calories: numOrNull(item?.calories),
      protein: numOrNull(item?.protein),
      carbs: numOrNull(item?.carbs),
      fat: numOrNull(item?.fat),
    }))

    return {
      name: String(meal?.name ?? meal?.meal ?? `Meal ${index + 1}`),
      items,
      total_calories: numOrNull(meal?.total_calories) ?? sumCalories(items),
    }
  }

  if (meal?.food) {
    const item = {
      food: String(meal.food),
      calories: numOrNull(meal.calories),
      protein: numOrNull(meal.protein),
    }

    return {
      name: String(meal?.name ?? meal?.meal ?? `Meal ${index + 1}`),
      items: [item],
      total_calories: numOrNull(meal?.total_calories) ?? (Number(item.calories) || 0),
    }
  }

  return {
    name: String(meal?.name ?? meal?.meal ?? `Meal ${index + 1}`),
    items: [],
    total_calories: numOrNull(meal?.total_calories) ?? 0,
  }
}

const PLAN_WEEK_DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]

function normalizeWorkoutDay(day: any, index: number) {
  const exercises = Array.isArray(day?.exercises)
    ? day.exercises.map((ex: any) => ({
        name: String(ex?.name ?? "Exercise"),
        sets: numOrNull(ex?.sets),
        reps: numOrNull(ex?.reps),
      }))
    : []

  // Prefer the AI-generated day name if it looks like a real weekday;
  // fall back to Monday–Sunday by position so the UI can always match real dates
  const rawDay = day?.day ? String(day.day) : null
  const isWeekdayName = rawDay
    ? /^(monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/i.test(rawDay.trim())
    : false
  const resolvedDay = isWeekdayName ? rawDay!.charAt(0).toUpperCase() + rawDay!.slice(1).toLowerCase()
    : (PLAN_WEEK_DAYS[index] ?? `Day ${index + 1}`)

  return {
    day: resolvedDay,
    // "FULL_BODY" / "full_body" (the recommender's focus labels) -> "Full Body".
    type: day?.type
      ? /_/.test(String(day.type))
        ? String(day.type).replace(/_/g, " ").toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase()).trim()
        : String(day.type)
      : null,
    exercises,
    estimated_calories_burned:
      numOrNull(day?.estimated_calories_burned) ??
      numOrNull(day?.calories_burned) ??
      0,
  }
}

function normalizePlan(plan: any) {
  const rawDays = Array.isArray(plan?.diet_plan?.days) ? plan.diet_plan.days : []
  const days: DietDay[] = rawDays
    .filter((d: any) => Array.isArray(d?.meals) && d.meals.length > 0)
    .slice(0, 7)
    .map((d: any, i: number) => {
      const dayMeals = d.meals.map((meal: any, index: number) => normalizeMeal(meal, index))
      return { day: WEEKDAYS[i], meals: dayMeals, daily_total_calories: dayTotal(dayMeals) }
    })

  const rawDietMeals = plan?.diet_plan?.meals ?? plan?.meals ?? []

  const meals = days.length > 0
    ? days[0].meals
    : Array.isArray(rawDietMeals)
      ? rawDietMeals.map((meal: any, index: number) => normalizeMeal(meal, index))
      : []

  const rawWorkout = plan?.workout_plan ?? plan?.workouts ?? []

  const workout_plan = Array.isArray(rawWorkout)
    ? rawWorkout.map((day: any, index: number) => normalizeWorkoutDay(day, index))
    : []

  const daily_total_calories = days.length > 0
    ? Math.round(days.reduce((s, d) => s + (d.daily_total_calories ?? 0), 0) / days.length)
    : numOrNull(plan?.diet_plan?.daily_total_calories) ??
      meals.reduce((sum: number, meal: any) => sum + (Number(meal.total_calories) || 0), 0)

  return {
    diet_plan: {
      meals,
      ...(days.length > 0 ? { days } : {}),
      daily_total_calories,
    },
    workout_plan,
  }
}

function enforceWeeklyStructure(plan: any, restDays: number, intensity: "low" | "moderate" | "high") {
  const workoutPlan = Array.isArray(plan.workout_plan) ? [...plan.workout_plan] : []

  while (workoutPlan.length < 7) {
    const idx = workoutPlan.length
    workoutPlan.push(defaultWorkoutDay(PLAN_WEEK_DAYS[idx] ?? `Day ${idx + 1}`, idx, intensity))
  }

  if (workoutPlan.length > 7) {
    workoutPlan.length = 7
  }

  const forced = workoutPlan.map((day: any, index: number) => {
    const dayLabel = String(day?.day ?? PLAN_WEEK_DAYS[index] ?? `Day ${index + 1}`)
    const shouldBeRest = index >= 7 - restDays

    if (shouldBeRest) {
      return {
        day: dayLabel,
        type: "Rest",
        exercises: [],
        estimated_calories_burned: 0,
      }
    }

    if (isRestDay(day)) {
      return defaultWorkoutDay(dayLabel, index, intensity)
    }

    const baseBurn = Number(day?.estimated_calories_burned) || 250
    const adjustedBurn =
      intensity === "high" ? Math.round(baseBurn * 1.1) : intensity === "low" ? Math.round(baseBurn * 0.9) : baseBurn

    return {
      day: dayLabel,
      type: String(day?.type ?? "Workout"),
      exercises: Array.isArray(day?.exercises) ? day.exercises : [],
      estimated_calories_burned: adjustedBurn > 0 ? adjustedBurn : 250,
    }
  })

  return {
    ...plan,
    workout_plan: forced,
  }
}

function hasRecipes(rec: RecommendResponse | null): boolean {
  return Boolean(rec && rec.meals.some((m) => m.recipes.length > 0))
}

/**
 * Stage 2 output rendered for the LLaMA prompt: the calorie target plus, per
 * meal, the real recipes it may choose from. Food.com recipes carry nutrition
 * per serving, so the plan's numbers stop being invented.
 */
// Recommender exercises kept per strength day; the rest are standard lifts.
const MAX_RECOMMENDED_PER_DAY = 3

// Session types the exercise recommender is asked about for every plan.
const EXERCISE_FOCUSES: ExerciseFocus[] = ["push", "pull", "legs", "upper", "lower", "core", "full_body"]

/**
 * Model 2b output for the prompt: per session type, exercises already filtered
 * for the user's equipment, injuries and level, ranked by content similarity.
 */
function buildExerciseSeed(options: ExerciseResponse[]): string {
  const usable = options.filter((o) => o.recommendations.length > 0)
  if (usable.length === 0) return ""
  const lines = [
    "EXERCISE OPTIONS — from FitFusion's exercise recommender, already filtered for this user's equipment, injuries and level:",
  ]
  for (const o of usable) {
    lines.push(`${o.focus.toUpperCase()}: ${o.recommendations.map((r) => r.name).join("; ")}`)
  }
  lines.push(
    "Use these as a pool for variety, not a script: take AT MOST 3 of them per day. Each workout day must be built around 2-3 foundational, " +
      "well-known movements for its focus (e.g. squat, deadlift/RDL, lunge, bench/press, row, pull-up/pulldown, " +
      "overhead press, push-up), then accessories. Skip plyometric or balance drills on strength days, and skip " +
      "anything that is unusual or technically risky for this user's level. Do not add exercises that load an injured area."
  )
  return lines.join("\n")
}

function buildMealSeed(targets: CalorieTargets | null, rec: RecommendResponse | null): string {
  if (!targets) return ""

  const lines = [
    "DAILY CALORIE TARGET (Mifflin-St Jeor BMR x activity factor, adjusted for goal)",
    `- Target: ${targets.daily} kcal/day (BMR ${targets.bmr}, maintenance ${targets.tdee}).`,
    `- Per meal: ${targets.meals.map((m) => `${m.label}${m.role === "side" ? " side" : ""} ~${m.kcal_target} kcal`).join(", ")}.`,
  ]

  if (rec && hasRecipes(rec)) {
    lines.push(
      "",
      "DIET PLAN RULES:",
      "- The weekly menu is built automatically from FitFusion's meal recommender (real recipes, already filtered for this " +
        'user\'s dietary restrictions). Return "diet_plan": {"meals": []} and spend your effort on the workout plan.'
    )
  } else if (rec?.unsupported_restrictions.length) {
    lines.push(
      `- No verified recipes: the restriction(s) ${rec.unsupported_restrictions.join(", ")} cannot be checked ` +
        "automatically. Build meals yourself and follow them strictly."
    )
  }

  return lines.join("\n") + "\n\n"
}

/**
 * Diet instructions when the LLM writes the meals itself (no recipe options):
 * a different menu for each of the 7 days, with the user's meal count.
 */
function buildWrittenDietRules(targets: CalorieTargets | null, mealsPerDay: number, cuisine: string | null): string {
  const labels = targets
    ? Array.from(new Set(targets.meals.map((m) => m.label)))
    : ["Breakfast", "Lunch", "Dinner", "Snack", "Snack 2", "Snack 3"].slice(0, mealsPerDay)
  return [
    "WEEKLY DIET RULES:",
    '- diet_plan.days must have 7 entries, Monday to Sunday, each {"day": "Monday", "meals": [...]}.',
    `- Every day has exactly ${labels.length} meals named: ${labels.map((l) => `"${l}"`).join(", ")}, in that order.`,
    '- Each meal has 2-4 food items with realistic portions in the name (e.g. "2 boiled eggs", "1 cup cooked oats"); for every item give calories, protein, carbs and fat (grams).',
    ...(cuisine ? [`- Cuisine preference: ${cuisine.replace(/_/g, " ")}. Most meals should be ${cuisine.replace(/_/g, " ")} dishes.`] : []),
    "- Vary the menu: no main dish appears on more than 2 days of the week.",
    targets
      ? `- Each day totals about ${targets.daily} kcal.`
      : "- Keep each day's calories appropriate for the goal.",
    "- Also return diet_plan.meals = Monday's meals.",
  ].join("\n")
}

type RecipeOption = {
  food: string
  calories: number
  protein: number
  carbs: number | null
  fat: number | null
  sugar: number | null
  sodium_mg: number | null
  ingredients: string[]
  cuisine: string | null
  role: "main" | "side"
  recipe_id: number
  minutes: number | null
}

/**
 * A different recipe for every meal on every day of the week. Each meal slot
 * rotates through its own recommended recipes (distinct across slots, from
 * the recommender), so the week repeats a dish only when fewer than 7 recipes
 * passed the filters. Nutrition always comes from the recipe.
 */
function buildRecipeWeek(rec: RecommendResponse, targets: CalorieTargets) {
  const slots = targets.meals.map((t, i) => ({
    label: t.label,
    role: t.role ?? "main",
    options: (rec.meals[i]?.recipes ?? []).map(
      (r): RecipeOption => ({
        food: recipeTitle(r.name) + ((r.servings ?? 1) > 1 ? ` (${r.servings} servings)` : ""),
        calories: Math.round(r.kcal),
        protein: r.protein_g,
        carbs: r.carbs_g ?? null,
        fat: r.fat_g ?? null,
        sugar: r.sugar_g ?? null,
        sodium_mg: r.sodium_mg ?? null,
        ingredients: r.ingredients ?? [],
        cuisine: r.cuisine ?? null,
        role: t.role ?? "main",
        recipe_id: r.recipe_id,
        minutes: r.minutes ?? null,
      })
    ),
  }))
  const menu = buildWeeklyMenu(slots.map((s, i) => ({ label: s.label, kcalTarget: targets.meals[i].kcal_target, options: s.options })))
  const days: DietDay[] = WEEKDAYS.map((day, d) => {
    // A main and its side arrive as two consecutive meals with the same name:
    // serve them as one meal with two items.
    const meals: DietMeal[] = []
    for (const m of menu[d] as DietMeal[]) {
      const last = meals[meals.length - 1]
      if (last && last.name === m.name) {
        last.items = [...last.items, ...m.items]
        last.total_calories = (Number(last.total_calories) || 0) + (Number(m.total_calories) || 0)
      } else {
        meals.push({ ...m, items: [...m.items] })
      }
    }
    return { day, meals, daily_total_calories: dayTotal(meals) }
  })
  const distinct = new Set(days.flatMap((d) => d.meals.flatMap((m) => m.items.map((i) => i.recipe_id)))).size
  // Every recommended main per meal (and side, under "<meal> side"), so the
  // plan page can offer swaps.
  const options: Record<string, RecipeOption[]> = {}
  for (const s of slots) options[s.role === "side" ? `${s.label} side` : s.label] = s.options
  return { days, distinct, options }
}

/** Muscle groups the profile's injury text names, e.g. "mild knee pain" -> knee. */
function profilePainGroups(profile: JsonValue | null): string[] {
  return painGroupsFromText("", injuryListFromProfile(profile))
}

/** A prompt line forbidding exercises that load an injured area, or "". */
function injuryConstraint(profile: JsonValue | null): string {
  const groups = profilePainGroups(profile)
  if (groups.length === 0) return ""
  const banned = Array.from(new Set(groups.flatMap((g) => INJURY_MUSCLE_KEYWORDS[g] ?? [])))
  return (
    `- HARD CONSTRAINT (injury: ${groups.join(", ")}): do NOT include any exercise involving ` +
    `${banned.join(", ")}. Use pain-free alternatives for the same muscles instead.\n`
  )
}

function buildPrompt(
  profile: JsonValue,
  restDays: number,
  metrics: JsonValue,
  difficultyBoost = false,
  recommenderSeed = "",
  exerciseCount = 6
) {
  const training = getTrainingIntensity(profile)
  const workoutDays = 7 - restDays

  const goal = asText(profile?.goal || pickFirstDefined(profile, ["goal", "primary_goal", "fitness_goal"])) || "N/A"
  const age = asText(profile?.age) || "N/A"
  const gender = asText(profile?.gender ?? profile?.sex) || "N/A"
  const height = asText(profile?.height) || "N/A"
  const weight = asText(profile?.weight) || "N/A"
  const activityLevel = asText(
    pickFirstDefined(profile, ["activity_level", "activityLevel", "activity", "daily_activity"])
  ) || "N/A"
  const dietType = asText(pickFirstDefined(profile, ["diet_preference", "diet_type", "dietType", "diet", "food_preference"])) || "N/A"
  const dietaryRestrictions = Array.isArray(profile?.dietary_restrictions) && profile.dietary_restrictions.length > 0
    ? (profile.dietary_restrictions as string[]).join(", ")
    : null
  const trainingStyle = asText(pickFirstDefined(profile, ["training_style", "trainingStyle", "workout_style"])) || "N/A"
  const sleepHours = asText(
    pickFirstDefined(profile, ["sleep_hours", "sleepHours", "sleep", "sleep_time"])
  ) || "N/A"
  const workoutTime = asText(
    pickFirstDefined(profile, ["workout_time", "daily_workout_time", "workoutDuration", "training_time"])
  ) || "N/A"
  const injuries = asText(
    pickFirstDefined(profile, ["injuries", "limitations", "injury", "physical_limitations"])
  ) || "No"
  const daysOff = asText(
    pickFirstDefined(profile, ["days_off", "rest_days", "days_off_per_week", "rest_days_per_week"])
  ) || String(restDays)

  const extraFields = Object.fromEntries(
    Object.entries(profile || {}).filter(
      ([key]) =>
        ![
          "id",
          "user_id",
          "created_at",
          "updated_at",
          "email",
          "avatar_url",
          "full_name",
        ].includes(key)
    )
  )

  return `
You are an expert fitness coach.

Return STRICT JSON ONLY. No markdown. No explanation. No code fences.

${recommenderSeed}

You MUST consider all onboarding steps and every usable profile field:
1) Goal
2) Body stats
3) Activity level
4) Diet type / food preference
5) Weekly training availability
6) Lifestyle constraints and recovery

Use EXACTLY this schema:

{
  "diet_plan": {
    "meals": [
      {
        "name": "Breakfast",
        "items": [
          {
            "food": "Food name",
            "calories": 400,
            "protein": 25,
            "carbs": 45,
            "fat": 12
          }
        ],
        "total_calories": 400
      }
    ],
    "daily_total_calories": 1800
  },
  "workout_plan": [
    {
      "day": "Day 1",
      "type": "Push",
      "exercises": [
        {
          "name": "Bench Press",
          "sets": 4,
          "reps": 8
        }
      ],
      "estimated_calories_burned": 350
    }
  ]
}

Hard rules:
- Total days must be exactly 7
- Rest days must be exactly ${restDays}
- Workout days must be exactly ${workoutDays}
- Rest days must have type "Rest", empty exercises, and 0 calories burned
- Workout days must have NON-ZERO calories burned
- DO NOT create extra rest days
- DO NOT ignore rest day count

CRITICAL:
${
  restDays === 0
    ? '- ALL 7 days MUST be workout days. NO rest day allowed.'
    : `- EXACTLY ${restDays} rest days must exist.`
}

- Every workout day must have EXACTLY ${exerciseCount} exercises (on cardio/conditioning days, count intervals or drills as exercises)
- Order exercises compound first, then accessories, then core or a finisher
- Calories and protein must be numbers
- Keep the plan realistic and balanced
- Make the response valid JSON only

${difficultyBoost ? `ADAPTIVE DIFFICULTY UPGRADE:
The user has completed 75%+ of their assigned workouts over the last 2 weeks. Increase workout intensity noticeably:
- Add 1 extra set to each strength exercise
- Increase reps by 2-3 per set
- Swap 1-2 exercises per day for harder variations (keep the exercise count unchanged)
- Reduce rest time between sets (suggest 60-90s instead of 2min)
- Increase estimated_calories_burned by 15-20%
Keep the plan safe and injury-free. Just make it more challenging overall.

` : ""}User profile:
Goal: ${goal}
Age: ${age}
Gender: ${gender}
Height: ${height}
Weight: ${weight}
Activity level: ${activityLevel}
Diet type / preference: ${dietType}
${dietaryRestrictions ? `Dietary restrictions: ${dietaryRestrictions}` : "Dietary restrictions: None"}
Training style: ${trainingStyle}
Sleep hours: ${sleepHours}
Workout time available: ${workoutTime}
Days off per week: ${daysOff}
Injuries / limitations: ${injuries}

Derived coaching rules:
- Training intensity: ${training.intensity}
- Recovery priority: ${training.sleepHours !== null && training.sleepHours < 6 ? "High" : "Normal"}
- Workout duration guidance: ${training.workoutMinutes ?? "N/A"} minutes
- Avoid aggravating injuries: ${injuries !== "No" ? "Yes" : "No"}
${injuryConstraint(profile)}- Never put the same muscle group on consecutive days (no Legs day followed by another Legs/Lower day); spread push, pull and legs across the week
- Respect rest days and recovery completely
${dietaryRestrictions ? `- DIETARY RESTRICTIONS: ${dietaryRestrictions}. ALL meal suggestions MUST comply with these restrictions. Do not include any foods that violate them.` : ""}

Current metrics:
BMI: ${metrics.bmi ?? "N/A"}
Estimated Body Fat %: ${metrics.estimated_body_fat_percent ?? "N/A"}
Target BMI: ${metrics.target_bmi ?? "N/A"}
Target Body Fat %: ${metrics.target_body_fat_percent ?? "N/A"}
Status: ${metrics.status ?? "N/A"}

Additional onboarding data:
${JSON.stringify(extraFields, null, 2)}
`
}

export async function POST(req: Request) {
  try {
    const supabase = getSupabase()
    const groq = getGroqClient()

    const body = await req.json().catch(() => ({}))
    const userId = body?.userId

    if (!userId) {
      return NextResponse.json({ error: "User ID is required" }, { status: 400 })
    }

    const authHeader = req.headers.get("Authorization")
    if (!authHeader?.startsWith("Bearer ")) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }
    const token = authHeader.replace("Bearer ", "")
    const { data: { user: authUser }, error: authError } = await supabase.auth.getUser(token)
    if (authError || !authUser || authUser.id !== userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    let profile: JsonValue | null = null

    const byId = await supabase
      .from("profiles")
      .select("*")
      .eq("id", userId)
      .maybeSingle()

    if (byId.data) {
      profile = byId.data as JsonValue
    } else {
      const byUserId = await supabase
        .from("profiles")
        .select("*")
        .eq("user_id", userId)
        .maybeSingle()

      if (byUserId.data) {
        profile = byUserId.data as JsonValue
      }
    }

    if (!profile) {
      return NextResponse.json({ error: "Profile not found" }, { status: 404 })
    }

    // The latest weigh-in beats the onboarding weight: profiles.weight was
    // never updated by weight logs, so targets used a months-old number.
    const latestWeight = await supabase
      .from("weight_logs")
      .select("weight")
      .eq("user_id", userId)
      .order("date", { ascending: false })
      .limit(1)
      .maybeSingle()
    const loggedKg = Number(latestWeight.data?.weight)
    if (Number.isFinite(loggedKg) && loggedKg > 0) profile = { ...profile, weight: loggedKg }

    const restDays = getRestDays(profile, body)
    const metrics = calculateFitnessMetrics(profile)
    const training = getTrainingIntensity(profile)
    const difficultyBoost = body?.difficultyBoost === true

    // Plan size: chosen on the Plan page, else the previous plan's choice,
    // else derived from the profile (4 meals; exercises from workout time).
    const previous = await supabase
      .from("workout_plans")
      .select("plan")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle()
    const previousPrefs = (previous.data?.plan as JsonValue | null)?.meta?.preferences ?? {}
    const mealsPerDay = clampMealsPerDay(body?.mealsPerDay ?? previousPrefs?.meals_per_day ?? 4)
    // Cuisine preference ("indian", ...): a ranking preference for recipes and
    // an instruction for LLM-written menus. "any" clears it.
    const rawCuisine = body?.cuisine !== undefined ? body.cuisine : previousPrefs?.cuisine ?? null
    const cuisine = typeof rawCuisine === "string" && /^[a-z_]{2,24}$/.test(rawCuisine) && rawCuisine !== "any" ? rawCuisine : null
    // Lower-fat recipes first (opt-in; off by default per PROTOCOL_MACRO_BALANCE.md).
    const macroBalance = (typeof body?.macroBalance === "boolean" ? body.macroBalance : previousPrefs?.macro_balance) === true
    const exerciseChoice = body?.exercisesPerSession ?? previousPrefs?.exercises_per_session ?? null
    const exerciseCount = exercisesPerSession(training.workoutMinutes, exerciseChoice)

    // ── Stage 2: calorie target + recommended recipes, before the LLM call ──
    // If the ML service is unavailable the recipes are empty and the LLM writes
    // the weekly menu from the calorie target alone.
    const targets = calorieTargets({
      age: toNumber(profile.age, 0) || null,
      heightCm: parseHeightCm(profile.height),
      weightKg: parseWeightKg(profile.weight),
      gender: profile?.gender ?? profile?.sex,
      activityLevel: profile?.activity_level,
      goal: profile?.goal,
      mealsPerDay,
      withSides: true,
    })

    let recommendation: RecommendResponse | null = null
    let recommendationFromFallback = false
    const likedIds = targets ? await likedRecipeIds(supabase, userId) : []
    if (targets) {
      const recResult = await recommend({
        user_id: userId,
        meals: targets.meals.map(({ slot, kcal_target, min_protein_g }) => ({ slot, kcal_target, min_protein_g })),
        cuisine,
        macro_balance: macroBalance,
        dietary_restrictions: dietaryRestrictionsFromProfile(profile),
        liked_recipe_ids: likedIds,
        // One recipe per weekday plus a few spares to swap in.
        per_meal: 10,
      })
      recommendation = recResult.data
      recommendationFromFallback = recResult.fromFallback
      if (recResult.fromFallback) {
        console.warn(`[generate-plan] meal recommender fallback: ${recResult.reason}`)
      }
    }
    const recipeWeek = targets && recommendation && hasRecipes(recommendation) ? buildRecipeWeek(recommendation, targets) : null

    // ── Stage 2b: exercise options per session type (content-based) ──────────
    const exerciseResults = await Promise.all(
      EXERCISE_FOCUSES.map((focus) =>
        recommendExercises({
          focus,
          goal: profile?.goal ?? undefined,
          training_style: profile?.training_style ?? undefined,
          activity_level: profile?.activity_level ?? undefined,
          injuries: profilePainGroups(profile),
          k: 10,
        })
      )
    )
    const exerciseFromFallback = exerciseResults.some((r) => r.fromFallback)
    if (exerciseFromFallback) {
      console.warn(`[generate-plan] exercise recommender fallback: ${exerciseResults.find((r) => r.fromFallback)?.reason}`)
    }
    const exerciseOptions = exerciseResults.map((r) => r.data)

    const prompt = buildPrompt(
      profile,
      restDays,
      metrics,
      difficultyBoost,
      [
        buildMealSeed(targets, recommendation),
        recipeWeek ? "" : buildWrittenDietRules(targets, mealsPerDay, cuisine),
        buildExerciseSeed(exerciseOptions),
      ]
        .filter(Boolean)
        .join("\n\n"),
      exerciseCount
    )

    const response = await groq.chat.completions.create({
      model: GROQ_MODEL,
      messages: [{ role: "user", content: prompt }],
      temperature: 0.35,
      max_tokens: 12000,
      response_format: { type: "json_object" },
    })

    const raw = response.choices[0]?.message?.content?.trim()

    if (!raw) {
      throw new Error("AI failed to return content")
    }

    const parsed = extractJson(raw)
    const normalized = normalizePlan(parsed)
    const weekly = enforceWeeklyStructure(normalized, restDays, training.intensity)
    // The prompt forbids these; code guarantees it. No rest day is added: the
    // injury is ongoing, not this week's news.
    const painGroups = profilePainGroups(profile)
    const injuryStrip = applyInjuryAdjustments(weekly.workout_plan, painGroups, { addRestDay: false })

    // Every workout day gets exactly `exerciseCount` exercises: extras are
    // trimmed, gaps (including ones the injury filter left) are filled from
    // the recommender's picks for that focus, then a built-in library — never
    // with an exercise that loads an injured area.
    const planWeightKg = parseWeightKg(profile.weight) ?? 70
    const bodyweight = isBodyweightStyle(profile?.training_style)
    const optionsByFocus = Object.fromEntries(exerciseOptions.map((o) => [o.focus, o.recommendations.map((r) => r.name)]))
    // Top-ups use only the recommender's strength picks: plyometric and
    // stretching drills made "Lower" days read like a warm-up.
    const strengthByFocus = Object.fromEntries(
      exerciseOptions.map((o) => [o.focus, o.recommendations.filter((r) => !r.category || r.category === "strength").map((r) => r.name)])
    )
    const isBlocked = (name: string) => painGroups.some((g) => exerciseTargetsGroup(name, g))
    // Recommender metadata by name, so drills the LLM copied can be recognised.
    const categoryByName = new Map(
      exerciseOptions.flatMap((o) => o.recommendations.map((r) => [r.name.trim().toLowerCase(), r.category ?? null] as const))
    )
    let exercisesAdded = 0
    const focusSeen: Record<string, number> = {}
    const sized = injuryStrip.workoutPlan.map((day: any) => {
      if (isRestDay(day)) return day
      const before = Array.isArray(day.exercises) ? day.exercises.length : 0
      const focus = focusOfDayType(day.type)
      const preferred = focus === "cardio" ? [] : strengthByFocus[focus === "full" ? "full_body" : focus] ?? []
      const cleaned = enforceStrengthDay((day.exercises ?? []) as PlanExercise[], {
        dayType: day.type,
        bodyweight,
        isBlocked,
        categoryOf: (name) => categoryByName.get(name.trim().toLowerCase()) ?? null,
      })
      // At most 3 recommender picks per strength day: they add variety, but
      // a whole session of them read like a random list (Guillotine Bench
      // Press, Kipping Muscle Up). The rest are standard exercises.
      const strengthDay = !["cardio", "core"].includes(focus)
      let fromRecommender = 0
      const capped = strengthDay
        ? cleaned.filter((e) => !categoryByName.has(String(e.name).trim().toLowerCase()) || ++fromRecommender <= MAX_RECOMMENDED_PER_DAY)
        : cleaned
      const exercises = fitExerciseCount(capped, exerciseCount, {
        dayType: day.type,
        preferred: strengthDay ? [] : preferred,
        bodyweight,
        isBlocked,
        rotate: (focusSeen[focus] = (focusSeen[focus] ?? -1) + 1),
      })
      exercisesAdded += Math.max(0, exercises.length - before)
      // Burn from the exercises themselves (MET x weight x minutes), the same
      // formula "Modify with AI" uses, so longer sessions show a larger burn.
      const burn = exercises.reduce(
        (sum, ex) => sum + calculateWorkoutCalories(planWeightKg, estimateExerciseDurationMinutes(ex as any), String(ex.name)),
        0
      )
      return { ...day, exercises, estimated_calories_burned: Math.max(50, Math.round(burn)) }
    })

    const workoutPlan = separateConsecutiveFocus(sized)
    const diet = recipeWeek
      ? {
          meals: recipeWeek.days[0].meals,
          days: recipeWeek.days,
          options: recipeWeek.options,
          meals_per_day: mealsPerDay,
          daily_total_calories: Math.round(
            recipeWeek.days.reduce((s, d) => s + (d.daily_total_calories ?? 0), 0) / recipeWeek.days.length
          ),
          daily_calorie_target: targets?.daily ?? null,
        }
      : {
          ...weekly.diet_plan,
          meals_per_day: mealsPerDay,
          daily_calorie_target: targets?.daily ?? null,
        }

    const plan = {
      diet_plan: diet,
      workout_plan: workoutPlan,
      fitness_metrics: metrics,
      meta: {
        rest_days: restDays,
        workout_days: 7 - restDays,
        total_days: 7,
        intensity: training.intensity,
        sleep_hours: training.sleepHours,
        workout_minutes: training.workoutMinutes,
        injuries: training.injuries,
        injury_groups: painGroups,
        removed_for_injury: injuryStrip.removedExercises,
        preferences: {
          meals_per_day: mealsPerDay,
          exercises_per_session: exerciseChoice === null ? null : exerciseCount,
          cuisine: cuisine ?? "any",
          macro_balance: macroBalance,
        },
        exercises_per_session: exerciseCount,
        exercises_added_to_reach_count: exercisesAdded,
        exercise_recommender: {
          from_fallback: exerciseFromFallback,
          model_version: exerciseOptions[0]?.model_version ?? null,
          options: optionsByFocus,
        },
        meal_recommender: {
          daily_calorie_target: targets?.daily ?? null,
          bmr: targets?.bmr ?? null,
          maintenance_calories: targets?.tdee ?? null,
          method: recommendation?.method ?? null,
          cold_start: recommendation?.cold_start ?? null,
          history_size: recommendation?.history_used?.length ?? 0,
          model_version: recommendation?.model_version ?? null,
          from_fallback: recommendationFromFallback,
          applied_restrictions: recommendation?.applied_restrictions ?? [],
          unsupported_restrictions: recommendation?.unsupported_restrictions ?? [],
          reason: recommendation?.reason ?? (targets ? null : "age, height or weight missing"),
          menu_source: recipeWeek ? "recommended_recipes" : "llm_written",
          distinct_recipes_in_week: recipeWeek?.distinct ?? null,
        },
      },
    }

    const today = new Date().toISOString().split("T")[0]

    // Save workout plan
    const { error: saveError } = await supabase.from("workout_plans").insert({
      user_id: userId,
      date: today,
      plan,
    })

    if (saveError) {
      console.warn("Plan save warning:", saveError.message)
    }

    // Save body metrics snapshot so home/analytics pages can read it
    const heightCm = parseHeightCm(profile.height)
    const weightKg = parseWeightKg(profile.weight)
    const { error: metricsError } = await supabase.from("body_metrics").insert({
      user_id: userId,
      date: today,
      bmi: metrics.bmi,
      estimated_body_fat_percent: metrics.estimated_body_fat_percent,
      target_bmi: metrics.target_bmi,
      target_body_fat_percent: metrics.target_body_fat_percent,
      status: metrics.status,
      weight: weightKg,
      height: heightCm,
      goal: String(profile?.goal ?? ""),
    })

    if (metricsError) {
      console.warn("Body metrics save warning:", metricsError.message)
    }

    return NextResponse.json({
      plan,
      fitness_metrics: metrics,
    })
  } catch (error: any) {
    console.error("GENERATE PLAN ERROR:", error)
    return NextResponse.json(
      { error: error.message || "Failed to generate plan" },
      { status: 500 }
    )
  }
}