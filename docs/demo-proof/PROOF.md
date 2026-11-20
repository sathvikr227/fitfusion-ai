# All 5 models — live proof (2026-11-14)

Tested in Chrome on `http://localhost:3000`, logged in as sudhasathvik@gmail.com,
with the ML service running locally (`/healthz`: all 8 artifacts loaded, `model_errors: {}`).
Every row below came back with `from_fallback: false`.

| # | Model | Where in the app | Served version | Result |
|---|---|---|---|---|
| 1 | Calorie (XGBoost + SHAP) | Progress → Cardio → Save (30 min, 5 km, HR 148) | XGBoost HR model | 225 kcal; SHAP: heart rate +1.44, age −0.65, height +0.31, sex +0.19, weight +0.10 kcal/min |
| 2 | Hybrid meal recommender + exercise recommender | Plan & AI → Regenerate Plan (Version 8) | `meal-popularity-v1+meal-hybrid-v1` (method `hybrid_popularity_als_content`, 4 eaten recipes, not cold start); `exercise-content-v1` | 4 meals with Food.com recipe IDs, 2217 kcal/day target |
| 3 | Injury risk (XGBoost, round 2) | Home → Weekly Check-In; Analytics | `injury-load-r2-v1` | 1.8% risk next week, 1.34× base rate, not elevated |
| 4 | Trajectory Transformer | Home → Weekly Check-In; Analytics | `trajectory-runs-transformer-v1` | PLATEAU (P = 0.58), from the last 4 runs |
| 5 | PPO RL agent (round 3) | Home → Weekly Check-In | `rl-ppo-v3-round3` | 1st check-in: REDUCE −15% (active hamstring injury); 2nd: MAINTAIN |

Files in this folder:
- `model1_calorie_xgboost_shap.jpg`: the Cardio tab after saving
- `models3-4-5_weekly_checkin.jpg`: the "How this plan was decided" panel
- `weekly_checkin_form.jpg`: the check-in form
- `ml-service-requests.log`: every model request the service answered (all HTTP 200)

Demo data: 15 runs from the last 5 weeks were added to `cardio_logs` (notes
`[demo-seed]`), because Model 4 needs at least 5 run-days and the account had
only one. Remove them with `delete from cardio_logs where notes like '[demo-seed]%'`.
