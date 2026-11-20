// Run with: npm test
import assert from "node:assert/strict"
import { test } from "node:test"

import { buildWeeklyMenu, dishWords, pickVaried, recipeTitle } from "./weekly-menu.ts"

const opt = (food, calories, id) => ({ food, calories, recipe_id: id })

test("recipe titles restore apostrophes and capitalise words", () => {
  assert.equal(recipeTitle("gram edna s fluffy pancakes"), "Gram Edna's Fluffy Pancakes")
  assert.equal(recipeTitle("5 minute vegan pancakes"), "5 Minute Vegan Pancakes")
})

test("dish words drop generic words and plurals", () => {
  assert.deepEqual(dishWords("Basic Pancakes"), ["pancake"])
  assert.deepEqual(dishWords("Easy Chicken Enchiladas"), ["chicken", "enchilada"])
})

test("no dish word appears more than twice when there are alternatives", () => {
  const options = [
    opt("Fluffy Pancakes", 400, 1), opt("Vegan Pancakes", 420, 2), opt("Buttermilk Pancakes", 410, 3),
    opt("Oatmeal Bowl", 380, 4), opt("Veggie Omelette", 390, 5), opt("Breakfast Burrito", 450, 6),
    opt("Greek Yogurt Parfait", 300, 7), opt("Avocado Toast", 350, 8), opt("Granola Bowl", 360, 9),
  ]
  const picks = pickVaried(options)
  assert.equal(picks.length, 7)
  assert.equal(picks.filter((p) => /pancake/i.test(p.food)).length, 2)
})

test("repeats only when there are fewer than 7 options", () => {
  const picks = pickVaried([opt("A Dish", 100, 1), opt("B Dish", 200, 2)])
  assert.equal(picks.length, 7)
})

test("days are balanced around the target", () => {
  const spread = (n, base, step) => Array.from({ length: n }, (_, i) => opt(`Dish${i} ${base}`, base + i * step, base + i))
  const slots = [
    { label: "Breakfast", kcalTarget: 500, options: spread(7, 350, 50) },
    { label: "Lunch", kcalTarget: 700, options: spread(7, 500, 70) },
    { label: "Dinner", kcalTarget: 600, options: spread(7, 450, 50) },
  ]
  const days = buildWeeklyMenu(slots)
  assert.equal(days.length, 7)
  const totals = days.map((d) => d.reduce((s, m) => s + m.total_calories, 0))
  // Naive rotation would range 1300-2320 kcal; balancing keeps days within ~15%.
  assert.ok(Math.max(...totals) - Math.min(...totals) < 300, `spread ${totals}`)
  // Slot order kept and every day has all three meals.
  for (const d of days) assert.deepEqual(d.map((m) => m.name), ["Breakfast", "Lunch", "Dinner"])
})

test("empty slots are skipped", () => {
  const days = buildWeeklyMenu([
    { label: "Breakfast", kcalTarget: 400, options: [opt("Oats", 400, 1)] },
    { label: "Snack", kcalTarget: 100, options: [] },
  ])
  assert.deepEqual(days[0].map((m) => m.name), ["Breakfast"])
})

test("one day never gets two meals sharing a dish word when avoidable", () => {
  const names = ["Lasagna", "Curry", "Tacos", "Risotto", "Chili", "Paella", "Ramen"]
  const slots = [
    { label: "Lunch", kcalTarget: 600, options: names.map((n, i) => opt(`${n} Bowl ${i}`, 600 + i, i)) },
    { label: "Dinner", kcalTarget: 600, options: names.map((n, i) => opt(`${n} Plate ${i}`, 600 - i, 10 + i)) },
  ]
  for (const day of buildWeeklyMenu(slots)) {
    const [a, b] = day.map((m) => m.items[0].food.split(" ")[0])
    assert.notEqual(a, b)
  }
})
