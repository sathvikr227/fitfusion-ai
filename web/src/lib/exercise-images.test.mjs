// Run with: npm test
import assert from "node:assert/strict"
import { test } from "node:test"

import { exerciseImageUrl, exerciseWords } from "./exercise-images.ts"

const file = (url) => (url ? url.split("/exercises/")[1] : null)

test("exact names from the dataset match", () => {
  assert.equal(file(exerciseImageUrl("Weighted Pull Ups")), "Weighted_Pull_Ups/0.jpg")
  assert.equal(file(exerciseImageUrl("Hammer Curls")), "Hammer_Curls/0.jpg")
})

test("LLM-style names are normalised before matching", () => {
  assert.deepEqual(exerciseWords("Push‑Up (Beginner)"), ["pushup"])
  assert.ok(exerciseImageUrl("Push-Up (Beginner)"))
  assert.ok(exerciseImageUrl("Barbell Bench Press (Beginner)"))
})

test("vague or unknown names get no image rather than a wrong one", () => {
  assert.equal(exerciseImageUrl("Press"), null)
  assert.equal(exerciseImageUrl("Underwater basket weaving"), null)
  assert.equal(exerciseImageUrl(""), null)
  assert.equal(exerciseImageUrl(null), null)
})

test("the standard variant wins over a specialty one", () => {
  assert.equal(file(exerciseImageUrl("Barbell Bench Press (Beginner)")), "Barbell_Bench_Press_-_Medium_Grip/0.jpg")
  assert.equal(file(exerciseImageUrl("Flat Barbell Bench")), "Barbell_Bench_Press_-_Medium_Grip/0.jpg")
  assert.equal(file(exerciseImageUrl("Lat Pulldown")), "Wide-Grip_Lat_Pulldown/0.jpg")
  assert.equal(file(exerciseImageUrl("Decline Barbell Bench")), "Decline_Barbell_Bench_Press/0.jpg")
})

test("a single word only matches its plain barbell or dumbbell form", () => {
  assert.equal(file(exerciseImageUrl("Squat")), "Barbell_Squat/0.jpg")
  assert.equal(exerciseImageUrl("Dips"), null) // not "Dip Machine"
})
