// Run with: npm test
import assert from "node:assert/strict"
import { test } from "node:test"

import { exercisesPerSession, fitExerciseCount, focusOfDayType } from "./workout-volume.ts"
import { dietDays, mealsForDate, weekdayIndex } from "./diet-plan.ts"

test("exercise count follows workout time, or the user's choice", () => {
  assert.equal(exercisesPerSession(22), 4) // "15-30 mins"
  assert.equal(exercisesPerSession(37), 5) // "30-45 mins"
  assert.equal(exercisesPerSession(52), 6) // "45-60 mins"
  assert.equal(exercisesPerSession(60), 8) // "60+ mins"
  assert.equal(exercisesPerSession(null), 6)
  assert.equal(exercisesPerSession(22, 9), 9)
  assert.equal(exercisesPerSession(22, 42), 4) // out of range -> derived
})

test("days are topped up to the count without duplicates or blocked moves", () => {
  const day = [{ name: "Push-ups", sets: 3, reps: 12 }]
  const out = fitExerciseCount(day, 6, { dayType: "Push", isBlocked: (n) => /dip/i.test(n) })
  assert.equal(out.length, 6)
  assert.equal(new Set(out.map((e) => e.name.toLowerCase())).size, 6)
  assert.ok(!out.some((e) => /dip/i.test(e.name)))
  assert.equal(out[0].name, "Push-ups")
})

test("recommender picks come before the library, extras are trimmed", () => {
  const out = fitExerciseCount([], 2, { dayType: "Legs", preferred: ["Sumo Squat"] })
  assert.deepEqual(out.map((e) => e.name), ["Sumo Squat", "Barbell Back Squat"])
  const many = Array.from({ length: 9 }, (_, i) => ({ name: `Ex ${i}`, sets: 3, reps: 10 }))
  assert.equal(fitExerciseCount(many, 5).length, 5)
})

test("day types map to library families", () => {
  assert.equal(focusOfDayType("Upper Body"), "upper")
  assert.equal(focusOfDayType("HIIT Cardio"), "cardio")
  assert.equal(focusOfDayType("Legs & Glutes"), "legs")
})

test("weekly diet: each weekday gets its own meals; old plans repeat one day", () => {
  const days = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"].map((day, i) => ({
    day,
    meals: [{ name: "Lunch", items: [{ food: `Dish ${i}`, calories: 500 }] }],
  }))
  const weekly = { diet_plan: { days, meals: days[0].meals } }
  assert.equal(mealsForDate(weekly, "2026-11-20")[0].items[0].food, "Dish 4") // a Friday
  assert.equal(weekdayIndex("2026-11-22"), 6) // Sunday
  const old = { diet_plan: { meals: [{ name: "Lunch", items: [{ food: "Same", calories: 400 }] }] } }
  assert.equal(dietDays(old).length, 7)
  assert.equal(mealsForDate(old, "2026-11-22")[0].items[0].food, "Same")
  assert.deepEqual(mealsForDate(null), [])
})

test("strength days drop drills and lead with foundational lifts", async () => {
  const { enforceStrengthDay, isStaple } = await import("./workout-volume.ts")
  const cats = { "box jump": "plyometrics", "trail running/walking": "cardio", "kettlebell dead clean": "strength" }
  const day = [
    { name: "Kettlebell Dead Clean", sets: 3, reps: 8 },
    { name: "Box Jump", sets: 3, reps: 8 },
    { name: "Trail Running/Walking", sets: 1, reps: 20 },
  ]
  const out = enforceStrengthDay(day, { dayType: "Legs", categoryOf: (n) => cats[n.toLowerCase()] ?? null })
  assert.ok(!out.some((e) => /box jump|trail/i.test(e.name)))
  assert.ok(out.filter((e) => isStaple(e.name, "Legs")).length >= 2)
  assert.ok(isStaple(out[0].name, "Legs"))
  // cardio days untouched
  assert.equal(enforceStrengthDay(day, { dayType: "HIIT Cardio" }).length, 3)
  // staples that load an injured area are skipped
  const knee = enforceStrengthDay([], { dayType: "Legs", isBlocked: (n) => /squat|lunge|leg press|step/i.test(n) })
  assert.ok(!knee.some((e) => /squat|lunge|leg press|step/i.test(e.name)))
})

test("duplicates and high-risk moves are removed; repeat days differ", async () => {
  const { fitExerciseCount } = await import("./workout-volume.ts")
  const day = [
    { name: "Walking Lunges", sets: 3, reps: 12 },
    { name: "Bodyweight Walking Lunge", sets: 3, reps: 12 },
    { name: "Barbell Guillotine Bench Press", sets: 3, reps: 8 },
  ]
  const out = fitExerciseCount(day, 3, { dayType: "Legs" })
  assert.equal(out.filter((e) => /lunge/i.test(e.name)).length, 1)
  assert.ok(!out.some((e) => /guillotine/i.test(e.name)))
  const first = fitExerciseCount([], 6, { dayType: "Push", rotate: 0 }).map((e) => e.name)
  const second = fitExerciseCount([], 6, { dayType: "Push", rotate: 1 }).map((e) => e.name)
  assert.notDeepEqual(first, second)
})

import { mergeReplanWeek, topUpWeek } from "./workout-volume.ts"

const ex = (names) => names.map((name) => ({ name, sets: 3, reps: 10 }))

test("replan merge rejects repeated movements (Weekly Check-In wrote Leg Extension x5, 2026-12-09)", () => {
  const previous = [
    { day: "Wednesday", type: "Legs", exercises: ex(["Barbell Back Squat", "Romanian Deadlift", "Leg Press", "Walking Lunges", "Leg Curl", "Standing Calf Raises", "Leg Extension"]) },
    { day: "Sunday", type: "Rest", exercises: [] },
  ]
  const llm = [
    { day: "Wednesday", type: "Legs", exercises: ex(["Leg Extension", "Leg Extension", "Leg Extension", "Leg Extension", "Leg Extension", "Calf Raise", "Leg Extension"]) },
    { day: "Sunday", type: "Rest", exercises: [] },
  ]
  const { plan } = mergeReplanWeek(previous, llm)
  const names = plan[0].exercises.map((e) => e.name.toLowerCase())
  assert.equal(names.length, 7)
  assert.equal(new Set(names).size, 7)
  assert.equal(names.filter((n) => n.includes("leg extension")).length, 1)
  assert.equal(plan[0].type, "Legs")
  assert.equal(plan[1].type, "Rest")
})

test("replan merge keeps a sensible swap and the previous sets/reps", () => {
  const previous = [{ day: "Monday", type: "Push", exercises: [{ name: "Barbell Bench Press", sets: 4, reps: 8 }, { name: "Dips", sets: 3, reps: 10 }, { name: "Lateral Raises", sets: 3, reps: 15 }] }]
  const llm = [{ day: "Monday", type: "Push", exercises: [{ name: "Incline Dumbbell Press", sets: 9, reps: 30 }, { name: "Dips", sets: 3, reps: 10 }, { name: "Lateral Raises", sets: 3, reps: 15 }] }]
  const { plan, swaps } = mergeReplanWeek(previous, llm)
  assert.equal(swaps, 1)
  assert.deepEqual(plan[0].exercises[0], { name: "Incline Dumbbell Press", sets: 4, reps: 8 })
})

test("replan merge without an LLM rewrite repairs a week that already has duplicates", () => {
  const previous = [{ day: "Friday", type: "Full Body", exercises: ex(["Leg Extension", "Dumbbell Shoulder Press", "Dumbbell Shoulder Press", "Push-ups", "Leg Extension"]) }]
  const { plan } = mergeReplanWeek(previous, null)
  const names = plan[0].exercises.map((e) => e.name)
  assert.equal(names.length, 5)
  assert.equal(new Set(names).size, 5)
})

test("top-up refills an injury-stripped day without the blocked area", () => {
  const stripped = [{ day: "Wednesday", type: "Legs", exercises: ex(["Romanian Deadlift"]) }]
  const out = topUpWeek(stripped, [6], { isBlocked: (n) => /squat|lunge|leg press|extension|step/i.test(n) })
  assert.equal(out[0].exercises.length, 6)
  assert.ok(out[0].exercises.every((e) => !/squat|lunge|leg press|extension|step/i.test(e.name)))
})

import { enforceStrengthDay } from "./workout-volume.ts"
import { separateConsecutiveFocus } from "./plan-structure.ts"

test("strength days drop plyometric and balance drills", () => {
  const out = enforceStrengthDay(ex(["Barbell Back Squat", "Box Jump", "Balance Board", "Romanian Deadlift"]), { dayType: "Lower" })
  assert.deepEqual(out.map((e) => e.name), ["Barbell Back Squat", "Romanian Deadlift"])
})

test("Upper and Upper Body are not scheduled back to back", () => {
  const week = [
    { day: "Mon", type: "Push", exercises: ex(["a"]) },
    { day: "Tue", type: "Pull", exercises: ex(["b"]) },
    { day: "Wed", type: "Legs", exercises: ex(["c"]) },
    { day: "Thu", type: "Upper Body", exercises: ex(["d"]) },
    { day: "Fri", type: "Upper", exercises: ex(["e"]) },
    { day: "Sat", type: "Lower", exercises: ex(["f"]) },
    { day: "Sun", type: "Rest", exercises: [] },
  ]
  const out = separateConsecutiveFocus(week).map((d) => d.type)
  for (let i = 1; i < out.length; i++) assert.ok(!(/upper/i.test(out[i]) && /upper/i.test(out[i - 1])), out.join(","))
})
