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
