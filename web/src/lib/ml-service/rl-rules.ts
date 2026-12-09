/**
 * The masked threshold rule, mirroring `rule_based_action` and `safe_action` in
 * ml-service/app/rl_env.py. It answers whenever the PPO agent cannot (service
 * down, not configured, agent missing), so the app and the service must agree.
 *
 *   completion < 0.60 -> REDUCE,  > 0.85 -> INCREASE,  otherwise MAINTAIN
 *   safety mask: never INCREASE while injured or on < 5.5 h average sleep
 *
 * The mask turns INCREASE into MAINTAIN. It does not force REDUCE: an ongoing
 * injury keeps `injury_flag` at 1 every week, so forcing REDUCE cut a fully
 * adherent user's sets by 15% at every check-in until one set was left. The
 * exercises that load the injured area are stripped separately
 * (`applyInjuryAdjustments`).
 */

import type { RLAction } from "./types"

export const REDUCE_BELOW_COMPLETION = 0.6
export const INCREASE_ABOVE_COMPLETION = 0.85
export const SLEEP_FLOOR_FOR_INCREASE = 5.5

export const INTENSITY_DELTA: Record<RLAction, number> = {
  REDUCE: -0.15,
  MAINTAIN: 0,
  INCREASE: 0.15,
}

type RuleInput = {
  completion_rate: number
  sleep_avg: number
  injury_flag: number
}

export function safeAction(action: RLAction, input: RuleInput): RLAction {
  const unsafe = input.injury_flag >= 0.5 || input.sleep_avg < SLEEP_FLOOR_FOR_INCREASE
  return action === "INCREASE" && unsafe ? "MAINTAIN" : action
}

export function ruleBasedAction(input: RuleInput): RLAction {
  const action: RLAction =
    input.completion_rate < REDUCE_BELOW_COMPLETION
      ? "REDUCE"
      : input.completion_rate > INCREASE_ABOVE_COMPLETION
        ? "INCREASE"
        : "MAINTAIN"
  return safeAction(action, input)
}

// ── Subjective fatigue (Weekly Check-In) ─────────────────────────────────────
//
// The PPO agent's state has no input for how the week felt: a user who did 95%
// of the plan but rated it 2/5 and wrote "still felt fatigued" got MAINTAIN.
// The agent cannot be retrained on this tonight (the simulator has no rating
// signal), so it is a rule applied after the agent, like the safety mask:
//   1 signal  -> never INCREASE
//   2+        -> REDUCE (-15%)
// Signals: a rating of 2/5 or lower, energy "Low", fatigue words in the notes.
// Added 2026-12-09 after user review.

const FATIGUE_WORDS =
  /\b(?:fatigue|fatigued|tired|tiring|exhausted|exhaustion|drained|worn out|burn(?:ed|t)? ?out|no energy|low energy|lethargic|sluggish|overtrained|overtraining|sore all over|knackered|wiped out)\b/i

export type FatigueSignal = "low_rating" | "low_energy" | "fatigue_in_notes"

export function fatigueSignals(input: { weekRating?: number | null; energyLevel?: string | null; notes?: string | null }): FatigueSignal[] {
  const signals: FatigueSignal[] = []
  const rating = Number(input.weekRating)
  if (Number.isFinite(rating) && rating >= 1 && rating <= 2) signals.push("low_rating")
  if (String(input.energyLevel ?? "").trim().toLowerCase() === "low") signals.push("low_energy")
  // "not tired" / "no fatigue" are not complaints.
  const notes = String(input.notes ?? "")
  const match = notes.match(FATIGUE_WORDS)
  if (match && !/\b(?:not|no|never|wasn'?t|didn'?t feel)\s+(?:\w+\s+)?$/i.test(notes.slice(0, match.index))) {
    signals.push("fatigue_in_notes")
  }
  return signals
}

/** The final action after the fatigue rule, and whether the rule changed it. */
export function applyFatigue(action: RLAction, signals: FatigueSignal[]): { action: RLAction; overridden: boolean } {
  if (signals.length >= 2 && action !== "REDUCE") return { action: "REDUCE", overridden: true }
  if (signals.length === 1 && action === "INCREASE") return { action: "MAINTAIN", overridden: true }
  return { action, overridden: false }
}
