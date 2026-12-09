// Mirrors ml-service/app/schemas.py — keep in sync when adding fields.

// ── 1. Session energy expenditure ────────────────────────────────────────────
export type CalorieRequest = {
  weight_kg: number
  age?: number
  /** "Male" / "Female" from profiles.gender; anything else counts as unknown. */
  sex?: string
  /** Average session heart rate. With age and sex it unlocks the validated method. */
  avg_hr?: number
  /** Height in cm. Needed by the XGBoost model; without it the Keytel fallback runs. */
  height_cm?: number
  /** Send one of these two. The service normalises to hours. */
  duration_min?: number
  duration_hours?: number
  /** Dataset class ("Cardio" | "Strength" | "Yoga" | "HIIT"). */
  workout_type?: string
  /** Free-text exercise or day name; the service maps it onto a dataset class. */
  exercise?: string
  intensity?: "low" | "moderate" | "high"
}

/** SHAP breakdown of an XGBoost estimate, in kcal/min. base + sum(contributions) = kcal_per_min. */
export type CalorieExplanation = {
  base_kcal_per_min: number
  contributions: Record<string, number>
  inputs: Record<string, number>
  raw_model_kcal_per_min: number
}

export type CalorieResponse = {
  calories: number
  kcal_per_min: number
  /** heart_rate = calibrated XGBoost (or Keytel fallback), validated against lab calorimetry. */
  method: "heart_rate" | "met_table"
  /** Which estimator produced the number. */
  estimator: "xgboost" | "keytel" | "met"
  validated: boolean
  expected_error_kcal_per_min: number | null
  /** Why the MET estimate was used instead of the heart-rate method. */
  reason: string | null
  /** Why Keytel was used instead of XGBoost (e.g. no height on file). */
  fallback_reason: string | null
  explanation: CalorieExplanation | null
  warnings: string[]
  baseline_met_calories: number
  model_version: string
  workout_type: string
  stub: boolean
}

// ── 2. Meal recommender ──────────────────────────────────────────────────────
export type MealSlot = "breakfast" | "lunch" | "dinner" | "snack" | "side"

export type RecommendRequest = {
  meals: Array<{ slot: MealSlot; kcal_target: number; min_protein_g?: number }>
  dietary_restrictions?: string[]
  per_meal?: number
  exclude_recipe_ids?: number[]
  /** Food.com recipe IDs the user ate (plan meals marked eaten); drives the hybrid ranking. */
  liked_recipe_ids?: number[]
  /** Preferred cuisine ("indian", ...): matching recipes rank first; not a filter. */
  cuisine?: string | null
  /** Recipes with <= 35% of energy from fat first. Opt-in: it costs ~39% Recall@10
   *  (models/reports/meal_macro_balance.json). */
  macro_balance?: boolean
  user_id?: string
}

export type RecommendedRecipe = {
  recipe_id: number
  name: string
  kcal: number
  protein_g: number
  minutes: number
  likes_last_year: number
  likes_all_time: number
  /** Macros in grams and ingredients (catalog-v2); absent on older catalogs. */
  carbs_g?: number | null
  fat_g?: number | null
  sugar_g?: number | null
  sodium_mg?: number | null
  ingredients?: string[]
  cuisine?: string | null
  /** Weighted contribution of each hybrid signal (popularity, als, text). */
  score_breakdown?: Record<string, number>
  /** Servings in the portion (kcal and macros already scaled); >1 only for Indian breakfasts. */
  servings?: number
}

export type MealRecommendation = {
  slot: MealSlot
  kcal_min: number
  kcal_max: number
  /** True when the ±25% calorie band had too few recipes and ±50% was used. */
  widened: boolean
  recipes: RecommendedRecipe[]
}

export type RecommendResponse = {
  meals: MealRecommendation[]
  applied_restrictions: string[]
  /** Restrictions the ingredient filters cannot verify; no recipes are returned. */
  unsupported_restrictions: string[]
  reason: string | null
  method: string
  model_version: string
  /** Liked recipes the hybrid used; cold_start = ranked by popularity alone. */
  history_used?: number[]
  cold_start?: boolean
  stub: boolean
}

// ── 2b. Exercise recommender (content-based) ─────────────────────────────────
export type ExerciseFocus = "push" | "pull" | "legs" | "upper" | "lower" | "core" | "full_body"

export type ExerciseRequest = {
  focus: ExerciseFocus
  /** Profile values as stored, e.g. "Muscle Gain", "Home Workouts", "Moderately Active". */
  goal?: string
  training_style?: string
  activity_level?: string
  /** Injury groups: "knee" | "back" | "shoulder" | "hamstring". */
  injuries?: string[]
  equipment?: string[]
  k?: number
}

export type RecommendedExercise = {
  id: string
  name: string
  /** Cosine similarity between the session profile and the exercise. */
  score: number
  primary_muscles: string[]
  equipment: string | null
  level: string | null
  category: string | null
  mechanic: string | null
  why: string
}

export type ExerciseResponse = {
  focus: string
  goal: string
  level: string
  allowed_equipment: string[]
  injury_groups_excluded: string[]
  excluded_counts: Record<string, number>
  candidates_after_filters: number
  recommendations: RecommendedExercise[]
  note: string | null
  method: string
  model_version: string
  stub: boolean
}

// ── 3. Injury risk ───────────────────────────────────────────────────────────
/** One calendar day of training, in the units of the runners training data. */
export type DayLoad = {
  date?: string
  /** Trainings that day: 1 for any workout log, plus each cardio session. */
  sessions: number
  /** Running / jogging / treadmill distance, km. */
  total_km: number
  /** 1 if the day's logged exercises include a strength exercise. */
  strength: number
  /** Non-running cardio, hours. */
  alt_hours: number
}

export type InjuryRequest = {
  user_id: string
  /** 21 days (7 accepted from older clients), oldest first, ending yesterday. */
  recent_days?: DayLoad[]
  /** Exercise names logged in the last 7 days. */
  recent_exercises?: string[]
  /** Profile injuries, active injuries and reported pain, free text. */
  prior_injuries?: string[]
  /** Accepted, not used by the model. */
  sleep_avg_hours?: number
}

export type InjuryRisk = {
  knee: number
  back: number
  shoulder: number
  hamstring: number
  [k: string]: number
}

export type InjuryResponse = {
  /** Rule level per region (ordinal, not a probability). */
  risk: InjuryRisk
  threshold: number
  flagged: string[]
  /** Why each region has its level. */
  basis: Record<string, string>
  /** Calibrated probability of an injury on the next day; null without the model. */
  overall_risk: number | null
  /** overall_risk divided by the training data's injury rate. */
  relative_risk: number | null
  /** Which load window the overall score used, e.g. "last 21 days as 3 weekly summaries". */
  overall_basis?: string | null
  overall_threshold: number | null
  overall_elevated: boolean
  features_used: Record<string, number>
  imputed: string[]
  source: "request" | "supabase" | "fallback"
  model_version: string
  disclaimer: string
  stub: boolean
}

// ── 4. Transformer trajectory ────────────────────────────────────────────────
export type SessionFeatures = {
  /** Session duration in hours. */
  duration: number
  completion_rate: number
  workout_type?: string
  /** Monday = 0 for running sessions (the model's convention). */
  day_of_week?: number
  date?: string
  /** Running sessions only: the trajectory model needs both. */
  distance_km?: number
  gap_days?: number
}

export type TrajectoryRequest = {
  user_id: string
  sessions: SessionFeatures[]
}

export type TrajectoryLabel = "REGRESS" | "PLATEAU" | "IMPROVE"

export type TrajectoryResponse = {
  label: TrajectoryLabel
  /** 0 = REGRESS, 1 = PLATEAU, 2 = IMPROVE. */
  trajectory_score: number
  probs: Record<string, number>
  sessions_used: number
  model_version: string
  /** Why the completion-slope rule answered instead of the model. */
  reason?: string | null
  stub: boolean
}

// ── 5. RL action ─────────────────────────────────────────────────────────────
export type RLStateRequest = {
  user_id: string
  completion_rate: number
  /** Average hours per night. */
  sleep_avg: number
  injury_flag: number
  trajectory_score?: number
  streak?: number
  /** Round 3: product of (1 + applied intensity_delta) over past replans; 1 = the starting plan. */
  planned_intensity?: number
  /** Round 3: the last replan's applied action. */
  previous_action?: RLAction
}

export type RLAction = "REDUCE" | "MAINTAIN" | "INCREASE"

export type RLActionResponse = {
  action: RLAction
  /** -0.15, 0, or +0.15. */
  intensity_delta: number
  confidence: number
  state: number[]
  model_version: string
  /** INCREASE was replaced by MAINTAIN by the service's safety mask. */
  masked?: boolean
  /** Why the threshold rule answered instead of the PPO agent. */
  reason?: string | null
  stub: boolean
}
