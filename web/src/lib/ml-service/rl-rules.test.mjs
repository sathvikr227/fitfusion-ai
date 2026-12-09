// Run with: npm test   (node --test; Node 23.6+ loads the .ts module directly)
import assert from "node:assert/strict"
import { test } from "node:test"

import { INTENSITY_DELTA, ruleBasedAction, safeAction } from "./rl-rules.ts"

const state = (completion_rate, sleep_avg = 8, injury_flag = 0) => ({ completion_rate, sleep_avg, injury_flag })

// Same cases as test_threshold_rule_is_masked in ml-service/tests/test_model5_rl.py.
test("thresholds match the service's rule", () => {
  assert.equal(ruleBasedAction(state(0.5)), "REDUCE")
  assert.equal(ruleBasedAction(state(0.7)), "MAINTAIN")
  assert.equal(ruleBasedAction(state(0.95)), "INCREASE")
  // the boundaries belong to MAINTAIN
  assert.equal(ruleBasedAction(state(0.6)), "MAINTAIN")
  assert.equal(ruleBasedAction(state(0.85)), "MAINTAIN")
})

test("the mask holds an injured or short-slept user at MAINTAIN instead of INCREASE", () => {
  assert.equal(ruleBasedAction(state(0.95, 8, 1)), "MAINTAIN")
  assert.equal(ruleBasedAction(state(0.95, 5.0, 0)), "MAINTAIN")
  assert.equal(ruleBasedAction(state(0.95, 5.5, 0)), "INCREASE")
})

test("an injury or short sleep alone never forces REDUCE", () => {
  // An ongoing injury sets injury_flag every week; a fully adherent user must
  // not lose 15% of their sets at every check-in because of it.
  assert.equal(ruleBasedAction(state(1.0, 8, 1)), "MAINTAIN")
  assert.equal(ruleBasedAction(state(0.7, 8, 1)), "MAINTAIN")
  assert.equal(ruleBasedAction(state(0.7, 4, 0)), "MAINTAIN")
  // low completion still reduces, injured or not
  assert.equal(ruleBasedAction(state(0.4, 8, 1)), "REDUCE")
})

test("the mask only ever changes INCREASE", () => {
  for (const unsafe of [state(0.9, 8, 1), state(0.9, 3, 0)]) {
    assert.equal(safeAction("INCREASE", unsafe), "MAINTAIN")
    assert.equal(safeAction("MAINTAIN", unsafe), "MAINTAIN")
    assert.equal(safeAction("REDUCE", unsafe), "REDUCE")
  }
  assert.equal(safeAction("INCREASE", state(0.9)), "INCREASE")
})

test("intensity deltas are the service's ±15% steps", () => {
  assert.deepEqual(INTENSITY_DELTA, { REDUCE: -0.15, MAINTAIN: 0, INCREASE: 0.15 })
})

import { applyFatigue, fatigueSignals } from "./rl-rules.ts"

test("fatigue signals come from rating, energy and notes", () => {
  // The user's 2026-12-09 check-in: 95% done, 2 stars, Moderate, "still felt fatigued".
  const mine = fatigueSignals({ weekRating: 2, energyLevel: "Moderate", notes: "although I've completed all my workouts this week, I still felt fatigued" })
  assert.deepEqual(mine, ["low_rating", "fatigue_in_notes"])
  assert.deepEqual(fatigueSignals({ weekRating: 4, energyLevel: "Low", notes: "" }), ["low_energy"])
  assert.deepEqual(fatigueSignals({ weekRating: 5, energyLevel: "High", notes: "great week, not tired at all" }), [])
  assert.deepEqual(fatigueSignals({ weekRating: 3, energyLevel: "Moderate", notes: "felt exhausted by Friday" }), ["fatigue_in_notes"])
})

test("two fatigue signals reduce; one only blocks an increase", () => {
  assert.deepEqual(applyFatigue("MAINTAIN", ["low_rating", "fatigue_in_notes"]), { action: "REDUCE", overridden: true })
  assert.deepEqual(applyFatigue("INCREASE", ["low_rating", "low_energy"]), { action: "REDUCE", overridden: true })
  assert.deepEqual(applyFatigue("INCREASE", ["low_energy"]), { action: "MAINTAIN", overridden: true })
  assert.deepEqual(applyFatigue("MAINTAIN", ["low_energy"]), { action: "MAINTAIN", overridden: false })
  assert.deepEqual(applyFatigue("REDUCE", ["low_rating", "low_energy", "fatigue_in_notes"]), { action: "REDUCE", overridden: false })
  assert.deepEqual(applyFatigue("INCREASE", []), { action: "INCREASE", overridden: false })
})
