// How many exercises a workout day gets, and the exercises used to top a day up
// when the LLM writes too few.
//
// Before 2026-11-20 nothing set a count: the LLM usually wrote three exercises
// per day and the built-in templates had three, so every session looked the
// same size whatever time the user said they had.

export const MIN_EXERCISES = 3
export const MAX_EXERCISES = 10

export type PlanExercise = { name: string; sets: number | null; reps: number | null; [key: string]: unknown }

/**
 * Exercises per session from the profile's daily workout time
 * ("15-30 mins", "30-45 mins", "45-60 mins", "60+ mins") or an explicit choice.
 * Roughly 7-8 minutes per exercise including rest.
 */
export function exercisesPerSession(workoutMinutes: number | null, override?: unknown): number {
  const chosen = Math.round(Number(override))
  if (Number.isFinite(chosen) && chosen >= MIN_EXERCISES && chosen <= MAX_EXERCISES) return chosen
  if (workoutMinutes === null || !Number.isFinite(workoutMinutes)) return 6
  if (workoutMinutes <= 25) return 4
  if (workoutMinutes <= 40) return 5
  if (workoutMinutes <= 55) return 6
  if (workoutMinutes < 60) return 7
  return 8
}

/** True for styles without gym equipment. */
export function isBodyweightStyle(style: unknown) {
  return /home|calisthenic|bodyweight|yoga/i.test(String(style ?? ""))
}

type Focus = "push" | "pull" | "legs" | "core" | "cardio" | "full" | "upper" | "lower"

const GYM: Record<Focus, Array<[string, number, number]>> = {
  push: [["Barbell Bench Press", 4, 8], ["Incline Dumbbell Press", 3, 10], ["Seated Dumbbell Shoulder Press", 3, 10], ["Cable Chest Fly", 3, 12], ["Lateral Raises", 3, 15], ["Triceps Rope Pushdown", 3, 12], ["Overhead Triceps Extension", 3, 12], ["Dips", 3, 10], ["Push-ups", 3, 15], ["Front Raises", 3, 12]],
  pull: [["Pull-ups", 4, 8], ["Barbell Rows", 4, 8], ["Lat Pulldown", 3, 10], ["Seated Cable Row", 3, 12], ["Face Pulls", 3, 15], ["Dumbbell Biceps Curls", 3, 12], ["Hammer Curls", 3, 12], ["Single-Arm Dumbbell Row", 3, 10], ["Rear Delt Fly", 3, 15], ["Barbell Shrugs", 3, 12]],
  legs: [["Barbell Back Squat", 4, 8], ["Romanian Deadlift", 3, 10], ["Leg Press", 3, 12], ["Walking Lunges", 3, 12], ["Leg Curl", 3, 12], ["Leg Extension", 3, 12], ["Standing Calf Raises", 4, 15], ["Hip Thrust", 3, 10], ["Goblet Squat", 3, 12], ["Bulgarian Split Squat", 3, 10]],
  core: [["Plank", 3, 45], ["Hanging Leg Raises", 3, 12], ["Cable Crunch", 3, 15], ["Russian Twists", 3, 20], ["Dead Bug", 3, 12], ["Side Plank", 3, 30], ["Ab Wheel Rollout", 3, 10], ["Bicycle Crunches", 3, 20], ["Pallof Press", 3, 12], ["Mountain Climbers", 3, 30]],
  cardio: [["Treadmill Intervals", 1, 20], ["Stationary Bike", 1, 15], ["Rowing Machine", 1, 10], ["Jump Rope", 3, 60], ["Stair Climber", 1, 10], ["Battle Ropes", 3, 30], ["Burpees", 3, 12], ["Kettlebell Swings", 3, 15], ["Box Jumps", 3, 10], ["Elliptical", 1, 15]],
  full: [["Deadlift", 4, 6], ["Dumbbell Thrusters", 3, 10], ["Pull-ups", 3, 8], ["Push-ups", 3, 15], ["Goblet Squat", 3, 12], ["Kettlebell Swings", 3, 15], ["Burpees", 3, 12], ["Farmer's Carry", 3, 40], ["Renegade Rows", 3, 10], ["Plank", 3, 45]],
  upper: [["Incline Dumbbell Press", 3, 10], ["Lat Pulldown", 3, 10], ["Seated Dumbbell Shoulder Press", 3, 10], ["Seated Cable Row", 3, 12], ["Lateral Raises", 3, 15], ["Dumbbell Biceps Curls", 3, 12], ["Triceps Rope Pushdown", 3, 12], ["Face Pulls", 3, 15], ["Push-ups", 3, 15], ["Hammer Curls", 3, 12]],
  lower: [["Barbell Back Squat", 4, 8], ["Romanian Deadlift", 3, 10], ["Walking Lunges", 3, 12], ["Leg Press", 3, 12], ["Hip Thrust", 3, 10], ["Leg Curl", 3, 12], ["Standing Calf Raises", 4, 15], ["Step-ups", 3, 12], ["Goblet Squat", 3, 12], ["Glute Bridge", 3, 15]],
}

const BODYWEIGHT: Record<Focus, Array<[string, number, number]>> = {
  push: [["Push-ups", 4, 15], ["Pike Push-ups", 3, 10], ["Decline Push-ups", 3, 12], ["Bench Dips", 3, 12], ["Diamond Push-ups", 3, 10], ["Wide Push-ups", 3, 12], ["Shoulder Taps", 3, 20], ["Plank to Push-up", 3, 10], ["Archer Push-ups", 3, 8], ["Wall Handstand Hold", 3, 20]],
  pull: [["Pull-ups", 4, 8], ["Inverted Rows", 3, 12], ["Chin-ups", 3, 8], ["Superman Hold", 3, 30], ["Towel Rows", 3, 12], ["Reverse Snow Angels", 3, 15], ["Prone Y-T-W Raises", 3, 10], ["Scapular Pull-ups", 3, 10], ["Doorframe Rows", 3, 12], ["Bird Dog", 3, 12]],
  legs: [["Bodyweight Squats", 4, 20], ["Reverse Lunges", 3, 12], ["Bulgarian Split Squat", 3, 10], ["Glute Bridge", 3, 15], ["Step-ups", 3, 12], ["Wall Sit", 3, 45], ["Single-Leg Calf Raises", 3, 15], ["Jump Squats", 3, 12], ["Lateral Lunges", 3, 12], ["Single-Leg Glute Bridge", 3, 12]],
  core: [["Plank", 3, 45], ["Dead Bug", 3, 12], ["Bicycle Crunches", 3, 20], ["Leg Raises", 3, 15], ["Side Plank", 3, 30], ["Russian Twists", 3, 20], ["Mountain Climbers", 3, 30], ["Hollow Body Hold", 3, 30], ["Flutter Kicks", 3, 30], ["Bird Dog", 3, 12]],
  cardio: [["Jumping Jacks", 3, 40], ["High Knees", 3, 30], ["Burpees", 3, 12], ["Mountain Climbers", 3, 30], ["Skater Hops", 3, 20], ["Jump Rope", 3, 60], ["Butt Kicks", 3, 30], ["Squat Jumps", 3, 12], ["Brisk Walk", 1, 20], ["Shadow Boxing", 3, 60]],
  full: [["Burpees", 3, 12], ["Push-ups", 3, 15], ["Bodyweight Squats", 3, 20], ["Inverted Rows", 3, 12], ["Reverse Lunges", 3, 12], ["Mountain Climbers", 3, 30], ["Plank", 3, 45], ["Glute Bridge", 3, 15], ["Jumping Jacks", 3, 40], ["Bear Crawl", 3, 20]],
  upper: [["Push-ups", 4, 15], ["Inverted Rows", 3, 12], ["Pike Push-ups", 3, 10], ["Chin-ups", 3, 8], ["Bench Dips", 3, 12], ["Superman Hold", 3, 30], ["Diamond Push-ups", 3, 10], ["Shoulder Taps", 3, 20], ["Prone Y-T-W Raises", 3, 10], ["Plank to Push-up", 3, 10]],
  lower: [["Bodyweight Squats", 4, 20], ["Reverse Lunges", 3, 12], ["Glute Bridge", 3, 15], ["Bulgarian Split Squat", 3, 10], ["Step-ups", 3, 12], ["Wall Sit", 3, 45], ["Lateral Lunges", 3, 12], ["Single-Leg Calf Raises", 3, 15], ["Jump Squats", 3, 12], ["Single-Leg Glute Bridge", 3, 12]],
}

/** The library family for a day's type label ("Push", "Upper Body", "HIIT", …). */
export function focusOfDayType(type: unknown): Focus {
  const t = String(type ?? "").toLowerCase()
  if (/push|chest|tricep|shoulder/.test(t)) return "push"
  if (/pull|back|bicep/.test(t)) return "pull"
  if (/upper/.test(t)) return "upper"
  if (/leg|quad|hamstring/.test(t)) return "legs"
  if (/lower|glute/.test(t)) return "lower"
  if (/core|abs/.test(t)) return "core"
  if (/cardio|hiit|conditioning|run|endurance/.test(t)) return "cardio"
  return "full"
}

const MODIFIERS = new Set([
  "barbell", "dumbbell", "dumbbells", "kettlebell", "cable", "machine", "smith", "weighted", "bodyweight",
  "seated", "standing", "lying", "alternating", "alternate", "single", "one", "arm", "leg", "ez", "bar", "band",
])

/** Movement identity: "Weighted Pull Ups" and "Pull-ups" are both "pull up". */
function clean(name: unknown) {
  const words = String(name ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean)
  const core = words.filter((w) => !MODIFIERS.has(w)).map((w) => (w.length > 3 ? w.replace(/s$/, "") : w))
  return (core.length > 0 ? core : words).join(" ")
}

// High-risk variations that do not belong in a general plan: the bar path
// ends at the neck, or the movement relies on momentum at end range.
const HIGH_RISK = /guillotine|kipping|behind[- ]the[- ]neck|jefferson curl|good morning off pins/i

export function isHighRisk(name: string) {
  return HIGH_RISK.test(name)
}

// Plyometric, balance and mobility drills: fine on a cardio or conditioning
// day, but they made strength days read like a warm-up ("Box Jump, Balance
// Board" on a Lower day) when the recommender's categories were unavailable.
const DRILL = /box jump|balance board|bosu|jumping jacks?|skater|stretch|foam roll|mobility|yoga|plank jack/i

export function isDrill(name: string) {
  return DRILL.test(name)
}

/**
 * Brings a day to exactly `target` exercises: extra ones are dropped from the
 * end, missing ones are taken from `preferred` (the recommender's picks for
 * this focus) and then the built-in library. Names already on the day, and
 * names `isBlocked` rejects (injury filters), are skipped.
 */
export function fitExerciseCount(
  exercises: PlanExercise[],
  target: number,
  opts: { dayType?: unknown; preferred?: string[]; bodyweight?: boolean; isBlocked?: (name: string) => boolean; rotate?: number } = {}
): PlanExercise[] {
  // Same movement twice ("Walking Lunges" + "Bodyweight Walking Lunge") or a
  // high-risk variation never survives.
  const seen = new Set<string>()
  const unique = exercises.filter((e) => {
    const key = clean(e.name)
    if (!key || seen.has(key) || isHighRisk(String(e.name))) return false
    seen.add(key)
    return true
  })
  const out = unique.slice(0, target)
  if (out.length >= target) return out
  const have = new Set(out.map((e) => clean(e.name)))
  const base = (opts.bodyweight ? BODYWEIGHT : GYM)[focusOfDayType(opts.dayType)]
  // A second Push day starts further down the library, so it is not a copy
  // of the first. Staples lead the list, so rotation only reaches accessories
  // once the day already has its main lifts.
  const shift = base.length > 0 ? ((opts.rotate ?? 0) * 4) % base.length : 0
  const library = [...base.slice(shift), ...base.slice(0, shift)]
  // When injury filters exhaust the family (a knee-safe Legs day), related
  // families come next, then core work, so the day still reaches its count.
  const lib = opts.bodyweight ? BODYWEIGHT : GYM
  const related: Record<Focus, Focus[]> = {
    push: ["upper", "core"], pull: ["upper", "core"], upper: ["push", "pull", "core"], legs: ["lower", "core"],
    lower: ["legs", "core"], core: ["full"], cardio: ["full", "core"], full: ["core"],
  }
  const candidates: Array<[string, number, number]> = [
    ...(opts.preferred ?? []).map((n): [string, number, number] => [n, 3, 10]),
    ...library,
    ...related[focusOfDayType(opts.dayType)].flatMap((f) => lib[f]),
  ]
  for (const [name, sets, reps] of candidates) {
    if (out.length >= target) break
    const key = clean(name)
    if (!key || have.has(key) || opts.isBlocked?.(name)) continue
    have.add(key)
    out.push({ name, sets, reps })
  }
  return out
}

// Foundational movements per family. A strength day with fewer than two of
// these read like a random list (the recommender ranks by similarity only,
// so it surfaces "Single-Arm Linear Jammer" over a bench press).
const STAPLE: Partial<Record<Focus, RegExp>> = {
  push: /bench press|shoulder press|overhead press|military press|incline .*press|push-?ups?\b|\bdips?\b/i,
  pull: /pull-?ups?\b|chin-?ups?\b|\brows?\b|pulldown|deadlift/i,
  legs: /squat|deadlift|lunge|leg press|hip thrust|split squat|step-?ups?\b/i,
  lower: /squat|deadlift|lunge|leg press|hip thrust|split squat|step-?ups?\b|glute bridge/i,
  upper: /bench press|shoulder press|overhead press|incline .*press|push-?ups?\b|pull-?ups?\b|chin-?ups?\b|\brows?\b|pulldown/i,
  full: /squat|deadlift|lunge|press|push-?ups?\b|pull-?ups?\b|\brows?\b|thruster|swing/i,
}

export function isStaple(name: string, dayType: unknown) {
  const re = STAPLE[focusOfDayType(dayType)]
  return re ? re.test(name) : true
}

/**
 * Strength-day cleanup: drops drills whose recommender category is not
 * strength (box jumps, trail running, stretches on a Legs day) and makes sure
 * at least `minStaples` foundational lifts lead the session. Cardio and core
 * days are left alone. The caller tops the day back up to its count.
 */
export function enforceStrengthDay(
  exercises: PlanExercise[],
  opts: { dayType?: unknown; bodyweight?: boolean; isBlocked?: (name: string) => boolean; categoryOf?: (name: string) => string | null; minStaples?: number } = {}
): PlanExercise[] {
  const focus = focusOfDayType(opts.dayType)
  if (focus === "cardio" || focus === "core") return exercises
  const strengthOnly = exercises.filter((e) => {
    if (isHighRisk(String(e.name)) || isDrill(String(e.name))) return false
    const cat = opts.categoryOf?.(String(e.name)) ?? null
    return cat === null || cat === "strength" || cat === "powerlifting"
  })
  const min = opts.minStaples ?? 2
  const have = strengthOnly.filter((e) => isStaple(String(e.name), opts.dayType)).length
  if (have >= min) return strengthOnly
  const names = new Set(strengthOnly.map((e) => clean(e.name)))
  const library = (opts.bodyweight ? BODYWEIGHT : GYM)[focus]
  const added: PlanExercise[] = []
  for (const [name, sets, reps] of library) {
    if (have + added.length >= min) break
    if (!isStaple(name, opts.dayType) || names.has(clean(name)) || opts.isBlocked?.(name)) continue
    names.add(clean(name))
    added.push({ name, sets, reps })
  }
  // Staples first (compound lifts lead a session), then the rest.
  return [...added, ...strengthOnly]
}

type ReplanDay = {
  day?: string
  type?: string | null
  exercises?: Array<{ name?: unknown; sets?: unknown; reps?: unknown; [key: string]: unknown }>
  [key: string]: unknown
}

function isRestPlanDay(day: ReplanDay | null | undefined) {
  return !day || /\brest\b/i.test(String(day.type ?? "")) || !Array.isArray(day.exercises) || day.exercises.length === 0
}

/**
 * Merges the LLM's rewrite of a week into the previous week, exercise slot by
 * exercise slot. The LLM may only swap a movement: day names, day types, the
 * number of exercises and their sets/reps come from the previous week, a swap
 * that repeats a movement already on the day is rejected, and any gap is
 * filled from the library for that day's focus.
 *
 * Before 2026-12-09 the LLM's days were saved as returned, and Weekly Check-In
 * wrote "Leg Extension" five times into one Legs day.
 */
export function mergeReplanWeek<T extends ReplanDay>(
  previous: T[],
  rewritten: ReplanDay[] | null,
  opts: { bodyweight?: boolean } = {}
): { plan: T[]; swaps: number; rejected: number } {
  let swaps = 0
  let rejected = 0
  const plan = previous.map((prev, i) => {
    if (isRestPlanDay(prev)) return { ...prev }
    const base = (prev.exercises ?? []) as PlanExercise[]
    const proposed = Array.isArray(rewritten?.[i]?.exercises) ? rewritten![i].exercises! : []
    const out: PlanExercise[] = []
    const seen = new Set<string>()
    const take = (e: PlanExercise) => {
      const key = clean(e.name)
      if (!key || seen.has(key) || isHighRisk(String(e.name))) return false
      seen.add(key)
      out.push(e)
      return true
    }
    base.forEach((current, j) => {
      const candidate = typeof proposed[j]?.name === "string" ? String(proposed[j].name).trim() : ""
      if (candidate && clean(candidate) !== clean(current.name)) {
        if (take({ ...current, name: candidate })) {
          swaps++
          return
        }
        rejected++
      }
      take(current)
    })
    const target = Math.min(MAX_EXERCISES, Math.max(MIN_EXERCISES, base.length))
    const exercises = fitExerciseCount(out, target, { dayType: prev.type, bodyweight: opts.bodyweight, rotate: i })
    return { ...prev, exercises }
  })
  return { plan, swaps, rejected }
}

/**
 * Tops every workout day back up to its count after exercises were removed
 * (injury filters), never with a blocked or duplicate movement.
 */
export function topUpWeek<T extends ReplanDay>(
  plan: T[],
  counts: number[],
  opts: { bodyweight?: boolean; isBlocked?: (name: string) => boolean } = {}
): T[] {
  return plan.map((day, i) => {
    // A day the injury filter emptied is still a training day (by its type).
    if (/\brest\b/i.test(String(day.type ?? "")) || !Array.isArray(day.exercises)) return day
    const target = Math.min(MAX_EXERCISES, Math.max(MIN_EXERCISES, counts[i] ?? (day.exercises ?? []).length))
    const exercises = fitExerciseCount((day.exercises ?? []) as PlanExercise[], target, {
      dayType: day.type,
      bodyweight: opts.bodyweight,
      isBlocked: opts.isBlocked,
      rotate: i,
    })
    return { ...day, exercises }
  })
}
