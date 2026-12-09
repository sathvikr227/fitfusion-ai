import { NextRequest, NextResponse } from "next/server"
import Groq from "groq-sdk"
import { createClient } from "@supabase/supabase-js"

import { predictInjury, predictTrajectory, rlAction } from "../../../lib/ml-service"
import type {
  InjuryResponse,
  RLActionResponse,
  TrajectoryResponse,
} from "../../../lib/ml-service"
import { buildUserHistory } from "../../../lib/ml-service/history"
import {
  applyInjuryAdjustments,
  applyIntensityDelta,
  exerciseTargetsGroup,
  limitProgression,
  painGroupsFromText,
  type PlanDay,
} from "../../../lib/ml-service/injury-rules"
import { isBodyweightStyle, mergeReplanWeek, topUpWeek } from "../../../lib/workout-volume"
import { injuryListFromProfile } from "../../../lib/ml-service/profile"
import { INTENSITY_DELTA, applyFatigue, fatigueSignals } from "../../../lib/ml-service/rl-rules"
import { GROQ_MODEL } from "../../../lib/groq-model"

export const runtime = "nodejs"

/**
 * Weekly adaptive replan, orchestrating three of the five models:
 *
 *   1. Injury risk classifier  → per-muscle-group risk + rest-day / removal rules
 *   2. Transformer trajectory  → REGRESS / PLATEAU / IMPROVE over the last 4 sessions
 *   3. PPO agent               → final REDUCE / MAINTAIN / INCREASE decision
 *
 * Each call passes a fallback, so if the ML service is down the route behaves
 * exactly as it did before the models existed: the three completion-rate
 * thresholds decide the direction and no injury adjustments are applied.
 */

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
  if (!apiKey) throw new Error("GROQ_API_KEY is missing")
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

  return cleaned.slice(firstBrace, lastBrace + 1)
}

function parsePlan(raw: unknown) {
  if (!raw) return null
  if (typeof raw === "object") return raw as Record<string, any>
  if (typeof raw !== "string") return null
  return safeJsonParse(raw)
}

export async function POST(req: NextRequest) {
  try {
    // ── Auth ──────────────────────────────────────────────────────────────────
    const authHeader = req.headers.get("authorization") ?? ""
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null

    if (!token) {
      return NextResponse.json({ error: "Unauthorized: missing token" }, { status: 401 })
    }

    const supabase = getSupabase()
    const { data: { user }, error: authError } = await supabase.auth.getUser(token)

    if (authError || !user) {
      return NextResponse.json({ error: "Unauthorized: invalid token" }, { status: 401 })
    }

    const userId = user.id

    // ── Parse body ────────────────────────────────────────────────────────────
    let body: {
      weekRating?: number
      energyLevel?: string
      completionRate?: number
      notes?: string
    } = {}

    try {
      body = await req.json()
    } catch {
      // empty body is fine, defaults apply
    }

    const weekRating = typeof body.weekRating === "number" ? body.weekRating : 3
    const energyLevel = typeof body.energyLevel === "string" ? body.energyLevel : "Moderate"
    const clientCompletionRate = typeof body.completionRate === "number" ? body.completionRate : null
    const userNotes = typeof body.notes === "string" ? body.notes : ""

    const planRes = await supabase
      .from("workout_plans")
      .select("plan, created_at")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle()

    if (!planRes.data?.plan) {
      return NextResponse.json(
        { error: "No existing workout plan found. Generate a plan first." },
        { status: 400 }
      )
    }

    const currentPlanParsed = parsePlan(planRes.data.plan)
    const plannedWorkoutDays = (currentPlanParsed?.workout_plan ?? []).filter(
      (d: any) => String(d?.type ?? "").toLowerCase() !== "rest"
    ).length

    // ── One read of the user's week, shared with /api/ml-insights ─────────────
    const history = await buildUserHistory(supabase, userId, { plannedWorkoutDays })

    // The check-in screen computes its own rate from the same tick list; prefer
    // the server's, and only fall back to the client's when we had nothing.
    const actualCompletionRate =
      history.completionSource === "plan_ratio" && clientCompletionRate !== null
        ? Math.max(0, Math.min(100, clientCompletionRate))
        : history.completionRate

    const { avgSleep, streak, activeInjuries, profile, sessions } = history

    // ══ STEP 1 — Injury risk classifier ═══════════════════════════════════════
    // Pain the user told us about. Check-in notes are this week's pain; the
    // profile and injury tracker hold ongoing injuries. Both count for the RL
    // state and both strip exercises that load the area.
    const notePainGroups = painGroupsFromText(userNotes)
    const ongoingPainGroups = painGroupsFromText("", injuryListFromProfile(profile, activeInjuries))
    const reportedPainGroups = Array.from(new Set([...notePainGroups, ...ongoingPainGroups]))

    // Overall risk comes from the training-load model; this week's pain joins
    // the recorded injuries so the region rules can flag it.
    const injuryResult = await predictInjury({
      user_id: userId,
      ...history.injuryFeatures,
      prior_injuries: [...history.injuryFeatures.prior_injuries, ...notePainGroups],
    })
    const injury: InjuryResponse = injuryResult.data
    if (injuryResult.fromFallback) {
      console.warn(`[adaptive-replan] injury model fallback: ${injuryResult.reason}`)
    }

    const flaggedGroups = injury.flagged ?? []

    const injuryFlag =
      flaggedGroups.length > 0 ||
      injury.overall_elevated === true ||
      activeInjuries.length > 0 ||
      reportedPainGroups.length > 0
        ? 1
        : 0

    // ══ STEP 2 — Transformer trajectory ═══════════════════════════════════════
    let trajectory: TrajectoryResponse | null = null
    let trajectoryFromFallback = false
    if (history.trajectorySessions.length > 0) {
      const trajectoryResult = await predictTrajectory({ user_id: userId, sessions: history.trajectorySessions })
      trajectory = trajectoryResult.data
      trajectoryFromFallback = trajectoryResult.fromFallback
      if (trajectoryResult.fromFallback) {
        console.warn(`[adaptive-replan] trajectory model fallback: ${trajectoryResult.reason}`)
      }
    }
    const trajectoryScore = trajectory?.trajectory_score ?? 1

    // ══ STEP 3 — PPO agent makes the final call ═══════════════════════════════
    const rlResult = await rlAction({
      user_id: userId,
      completion_rate: actualCompletionRate / 100,
      sleep_avg: avgSleep ?? 7,
      injury_flag: injuryFlag,
      trajectory_score: trajectoryScore,
      streak,
      planned_intensity: history.rlHistory.planned_intensity,
      previous_action: history.rlHistory.previous_action,
    })
    let decision: RLActionResponse = rlResult.data
    if (rlResult.fromFallback) {
      console.warn(`[adaptive-replan] RL agent fallback: ${rlResult.reason}`)
    }

    // What the agent (or its rule fallback) chose, before the check-in rules.
    const modelAction = decision.action

    // Never add volume in the week the user reports pain.
    const heldForPain = notePainGroups.length > 0 && decision.action === "INCREASE"
    if (heldForPain) {
      decision = { ...decision, action: "MAINTAIN", intensity_delta: 0 }
    }

    // How the week felt is not in the agent's state: a 2/5 week with "still
    // felt fatigued" got MAINTAIN at 95% completion. Two fatigue signals
    // reduce, one blocks an increase (rl-rules.ts).
    const fatigue = fatigueSignals({ weekRating, energyLevel, notes: userNotes })
    const fatigueResult = applyFatigue(decision.action, fatigue)
    if (fatigueResult.overridden) {
      decision = { ...decision, action: fatigueResult.action, intensity_delta: INTENSITY_DELTA[fatigueResult.action] }
    }

    // ── Turn the action into a prompt directive ───────────────────────────────
    const adjustmentDirection =
      decision.action === "REDUCE"
        ? "REDUCE volume and intensity by about 15% (fewer sets, lower reps, easier exercises)"
        : decision.action === "INCREASE"
          ? "INCREASE intensity modestly (harder exercise variations; the app adds the extra sets and reps)"
          : "keep intensity similar"

    // Only the workout_plan goes to the LLM, as compact JSON. The whole plan
    // (weekly diet menu with recipes, previous ml_meta), pretty-printed, was
    // ~21k tokens: Groq rejected it with 413 (8k tokens/minute on this tier)
    // and every Weekly Check-In failed. The diet is merged back unchanged below.
    const previousWorkoutPlan: PlanDay[] = Array.isArray(currentPlanParsed?.workout_plan)
      ? currentPlanParsed.workout_plan
      : []
    const planJson = JSON.stringify(previousWorkoutPlan)

    const injuryDirective =
      flaggedGroups.length > 0
        ? `\nINJURY RISK ALERT: recent training load is high and ${flaggedGroups.join(", ")} ` +
          `${flaggedGroups.length === 1 ? "is a" : "are"} recorded injury area${flaggedGroups.length === 1 ? "" : "s"}. ` +
          `Avoid exercises that load ${flaggedGroups.join(" or ")}. Include an extra rest day. ` +
          `This is a risk indicator, not a diagnosed injury.`
        : injury.overall_elevated
          ? `\nTRAINING LOAD: the last 3 weeks are in the top 10% of injury-risk training load. Prefer ` +
            `recovery-friendly sessions. This is a risk indicator, not a diagnosed injury.`
          : ""

    const painDirective =
      reportedPainGroups.length > 0
        ? `\nREPORTED PAIN: ${reportedPainGroups.join(", ")}. Replace every exercise that loads ` +
          `${reportedPainGroups.join(" or ")} with a pain-free alternative for the same day. ` +
          `Do not add volume for that area.`
        : ""

    const prompt = `You are an expert personal trainer creating an adaptive workout plan update.

USER STATS THIS WEEK:
- Workout completion rate: ${actualCompletionRate}%
- Week satisfaction rating: ${weekRating}/5
- Energy level: ${energyLevel}
- Average sleep: ${avgSleep != null ? `${avgSleep} hours/night` : "unknown"}
- Current workout streak: ${streak} day(s)
- Predicted trajectory: ${trajectory?.label ?? "unknown"}
- User notes: "${userNotes || "none"}"

USER PROFILE:
${profile
  ? `Goal: ${profile.goal ?? "general fitness"}. Weight: ${profile.weight ?? "unknown"} kg. Activity level: ${profile.activity_level ?? "moderate"}. Injuries/limitations: ${profile.injuries ?? "none"}.`
  : "No profile data available."}

ADJUSTMENT DIRECTIVE: ${adjustmentDirection}${injuryDirective}${painDirective}

CURRENT WORKOUT PLAN (JSON array of days):
${planJson}

TASK: Modify this workout plan for next week based on the directive above.
- Keep each exercise's sets and reps as they are; the app applies the volume change itself
- If reducing: swap high-impact exercises for lower-impact alternatives
- If increasing: you may swap in more challenging variations of the same movement
- Keep the same overall structure (same number of days, same day names, same day types, same number of exercises per day)
- Every exercise within a day must be a DIFFERENT movement; never list the same exercise twice on a day
- A swap must train the same muscles as the exercise it replaces (a Pull day stays a Pull day)
- Return ONLY a single valid JSON object of the form {"workout_plan": [...]}, each day in the same format as above
- Do NOT include any explanation, markdown, or text outside the JSON`

    // ── Call Groq ─────────────────────────────────────────────────────────────
    // The LLM only swaps exercise variations; the ML decision is applied by the
    // deterministic steps below. If Groq fails (rate limit, outage, bad JSON)
    // the replan still runs on the current exercises instead of erroring.
    let llmWorkoutPlan: PlanDay[] | null = null
    let llmError: string | null = null
    try {
      const groq = getGroqClient()
      const completion = await groq.chat.completions.create({
        model: GROQ_MODEL,
        messages: [
          {
            role: "system",
            content:
              "You are an expert fitness coach. You output ONLY valid JSON workout plans. No markdown, no explanations — only the JSON object.",
          },
          {
            role: "user",
            content: prompt,
          },
        ],
        temperature: 0.4,
        response_format: { type: "json_object" },
        max_tokens: 4096,
      })

      const rawContent = completion.choices[0]?.message?.content ?? ""
      if (!rawContent.trim()) {
        throw new Error("Groq returned an empty response")
      }

      const parsed = safeJsonParse(extractJson(rawContent))
      const days = Array.isArray(parsed) ? parsed : parsed?.workout_plan
      // Same number of days, each with an exercises array, or it is not used.
      if (
        Array.isArray(days) &&
        days.length === previousWorkoutPlan.length &&
        days.every((d: any) => d && typeof d === "object" && Array.isArray(d.exercises ?? []))
      ) {
        llmWorkoutPlan = days as PlanDay[]
      } else {
        throw new Error("AI response was not a workout plan with the same days")
      }
    } catch (llmErr: any) {
      llmError = String(llmErr?.message ?? llmErr).slice(0, 300)
      console.warn("[adaptive-replan] LLM step failed, applying the ML decision to the current plan:", llmError)
    }

    // ── Deterministic post-processing ─────────────────────────────────────────
    // The LLM is asked to honour the directives; these steps guarantee it.
    // Its rewrite is merged slot by slot into last week's plan: day names,
    // types and exercise counts stay, a swap that repeats a movement on the
    // same day is rejected, and gaps are filled from the library.
    const bodyweight = isBodyweightStyle(profile?.training_style)
    const merged = mergeReplanWeek(previousWorkoutPlan, llmWorkoutPlan, { bodyweight })
    let workoutPlan: PlanDay[] = merged.plan
    // Exercises per day before any injury removal, so removed ones are replaced.
    const dayCounts = workoutPlan.map((d) => (d.exercises ?? []).length)

    const adjustment = applyInjuryAdjustments(workoutPlan, flaggedGroups)
    workoutPlan = adjustment.workoutPlan

    // Reported pain strips the exercises that load it, without a rest day: an
    // ongoing injury would otherwise cost one more training day every week.
    const painOnlyGroups = reportedPainGroups.filter((g) => !flaggedGroups.includes(g))
    const painAdjustment = applyInjuryAdjustments(workoutPlan, painOnlyGroups, { addRestDay: false })
    workoutPlan = painAdjustment.workoutPlan

    // Refill stripped slots with movements that do not load an injured area.
    const avoidGroups = Array.from(new Set([...flaggedGroups, ...reportedPainGroups]))
    workoutPlan = topUpWeek(workoutPlan, dayCounts, {
      bodyweight,
      isBlocked: (name) => avoidGroups.some((g) => exerciseTargetsGroup(name, g)),
    })

    // Backstop for the LLM ignoring "keep sets and reps": at most +1 set and
    // +2 reps per exercise, and +10% sets across the week. It runs before the
    // RL change, so it never trims the agent's own +15%.
    workoutPlan = limitProgression(previousWorkoutPlan, workoutPlan)
    // The RL action: -15% / 0 / +15% of the week's sets.
    workoutPlan = applyIntensityDelta(workoutPlan, decision.intensity_delta)

    const mlMeta = {
      version: 1,
      generated_at: new Date().toISOString(),
      completion_rate: actualCompletionRate,
      sleep_avg: avgSleep,
      streak,
      injury: {
        risk: injury.risk,
        threshold: injury.threshold,
        flagged: flaggedGroups,
        basis: injury.basis,
        overall_risk: injury.overall_risk,
        relative_risk: injury.relative_risk,
        overall_elevated: injury.overall_elevated,
        model_version: injury.model_version,
        from_fallback: injuryResult.fromFallback,
        disclaimer: injury.disclaimer,
      },
      trajectory: trajectory
        ? {
            label: trajectory.label,
            score: trajectory.trajectory_score,
            probs: trajectory.probs,
            sessions_used: trajectory.sessions_used,
            model_version: trajectory.model_version,
            reason: trajectory.reason ?? null,
            from_fallback: trajectoryFromFallback,
          }
        : null,
      rl: {
        action: decision.action,
        model_action: modelAction,
        intensity_delta: decision.intensity_delta,
        confidence: decision.confidence,
        state: decision.state,
        planned_intensity: history.rlHistory.planned_intensity,
        previous_action: history.rlHistory.previous_action,
        model_version: decision.model_version,
        from_fallback: rlResult.fromFallback,
      },
      fatigue: {
        week_rating: weekRating,
        energy_level: energyLevel,
        signals: fatigue,
        overridden: fatigueResult.overridden,
      },
      reported_pain: {
        from_notes: notePainGroups,
        ongoing: ongoingPainGroups,
        held_increase: heldForPain,
      },
      adjustments: {
        removed_exercises: [...adjustment.removedExercises, ...painAdjustment.removedExercises],
        rest_day_added: adjustment.restDayAdded,
      },
      llm: {
        used: llmWorkoutPlan != null,
        error: llmError,
        swaps_applied: merged.swaps,
        swaps_rejected: merged.rejected,
      },
    }

    // Everything except workout_plan (diet, meta, fitness metrics) is carried
    // over from the current plan untouched.
    const planToSave = {
      ...(currentPlanParsed ?? {}),
      workout_plan: workoutPlan,
      ml_meta: mlMeta,
    }

    // ── Save, with the audit columns when the migration has been applied ──────
    // Falls back to a plain insert so the route keeps working on databases that
    // have not run supabase/migrations/20260909_ml_audit_columns.sql yet.
    let insertError: { message: string } | null = null
    const withAudit = await supabase.from("workout_plans").insert({
      user_id: userId,
      plan: planToSave,
      injury_risk: injury.risk,
      ml_meta: mlMeta,
    })

    if (withAudit.error) {
      const plain = await supabase.from("workout_plans").insert({
        user_id: userId,
        plan: planToSave,
      })
      insertError = plain.error
      if (!plain.error) {
        console.warn(
          "[adaptive-replan] workout_plans.injury_risk / ml_meta columns missing — " +
            "risk scores stored inside plan.ml_meta only. Apply " +
            "supabase/migrations/20260909_ml_audit_columns.sql to enable the audit columns."
        )
      }
    }

    if (insertError) {
      throw new Error(`Failed to save updated plan: ${insertError.message}`)
    }

    // ── Response ──────────────────────────────────────────────────────────────
    let message: string
    if (decision.action === "REDUCE" && fatigueResult.overridden) {
      message =
        "You told us you felt fatigued, so next week's volume is reduced by about 15% even though you completed " +
        `${actualCompletionRate}% of your workouts. Recovery is part of progress.`
    } else if (decision.action === "REDUCE") {
      message =
        "Your plan has been adjusted to a more manageable intensity for next week. Keep going — consistency beats intensity!"
    } else if (decision.action === "INCREASE") {
      message =
        "Awesome work this week! Your plan has been leveled up for next week to keep challenging you."
    } else if (fatigueResult.overridden) {
      message = "You reported fatigue, so next week will not add load. Recovery is part of progress."
    } else if (heldForPain) {
      message =
        `Your volume is held steady this week because you mentioned ${notePainGroups.join(" and ")} pain. ` +
        "Exercises that load it have been swapped out. If it persists, rest it or see a professional."
    } else {
      message = "Your plan has been updated for next week."
    }

    if (flaggedGroups.length > 0) {
      message +=
        ` We also eased off ${flaggedGroups.join(" and ")} work and added a rest day` +
        " — your recent training load and recovery suggest a higher strain risk there."
    }

    return NextResponse.json({
      success: true,
      message,
      completionRate: actualCompletionRate,
      weekRating,
      adjustmentDirection,
      ml: {
        action: decision.action,
        modelAction,
        fatigue: { signals: fatigue, overridden: fatigueResult.overridden },
        intensityDelta: decision.intensity_delta,
        confidence: decision.confidence,
        trajectory: trajectory?.label ?? null,
        trajectoryScore,
        injuryRisk: injury.risk,
        flaggedGroups,
        removedExercises: [...adjustment.removedExercises, ...painAdjustment.removedExercises],
        reportedPainGroups,
        heldForPain,
        restDayAdded: adjustment.restDayAdded,
        streak,
        avgSleep,
        modelVersions: {
          injury: injury.model_version ?? null,
          trajectory: trajectory?.model_version ?? null,
          rl: decision.model_version ?? null,
        },
        overallInjuryRisk: injury.overall_risk ?? null,
        usedFallback: {
          injury: injuryResult.fromFallback,
          trajectory: sessions.length === 0 ? null : trajectoryFromFallback,
          rl: rlResult.fromFallback,
        },
      },
    })
  } catch (err: any) {
    console.error("[adaptive-replan] error:", err?.message ?? err)
    return NextResponse.json(
      { error: err?.message ?? "Internal server error" },
      { status: 500 }
    )
  }
}
