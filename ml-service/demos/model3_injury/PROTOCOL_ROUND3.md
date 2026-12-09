# Model 3 — round 3 protocol (pre-registered)

Written on 2026-11-20, **before** any round-3 feature was modelled or scored against the
label. Rounds 1 and 2 (`PROTOCOL.md`, `PROTOCOL_ROUND2.md`, `RESULTS.md`) stay as they are; this
is a third, separately reported attempt. The owner asked for it ("see if we can improve the
model performance", then chose Model 3, 2026-11-20).

## What is already known (disclosed so the reader can discount it)

- Round 2's results are known: nested XGBoost/LR on the 22 `WEEK` features scored out-of-fold
  ROC-AUC 0.595 [0.563, 0.626] on all 74 athletes; the served configuration is XGBoost depth 2
  x 100 trees; it tied a week-0-only logistic regression. The univariate AUC of each `WEEK`
  feature is known (most separating: `strength_w0`, 0.584).
- Lövdal et al. (2021) report higher AUCs on this data (0.724 for the day approach, quoted in
  `RESULTS.md`) with **athlete-normalised** features and bagged XGBoost. From memory of the
  paper (not re-read for this protocol), the normalisation used each athlete's statistics over
  their whole record, which includes the future and cannot be served. Round 3 tests a causal
  version of the same idea.
- Profiling done before writing this (row dates and label counts only, no model, no new
  feature compared with the label):
  - The week file has the same gap as the day file: **no injury row has a row the day before**
    (0% vs 98.9% of other rows; 98.4% of injury rows follow a gap of 22+ days).
  - Rows available in the lagged window −365…−28 days: at least 28 rows for 92.2% of injury
    rows and 89.9% of other rows (median 148 vs 149).

## Why round 2 is weak, and what changes

Grouped CV scores athletes the model never saw, so it can only compare a week with *other
runners'* weeks. 40 km is an easy week for one athlete and a spike for another. The
load-injury literature is about spikes relative to one's own normal. **Change:** add each
athlete's own baseline, computed only from the past, and express the last three weeks
relative to it.

**The baseline lag is 28 days, which is longer than the 21-day gap.** A baseline that reached
into the last 21 days would see the gap before injury rows (the round-2 leak). From day −28
back, injury and other rows have the same history available (above).

## Data

Unchanged from round 2: `week_approach_maskedID_timeseries.csv` (doi:10.34894/UWU9PV v2, CC0,
SHA-256 `261ba3a4…5a31`): 42,798 rows, 74 athletes, 575 injuries. Label: injury on the event day.

## Features

`WEEK` (22): exactly round 2 (`app.injury_load.WEEK_FEATURES`).

`REL` (24), computed by one function in `app/injury_load.py` for training and serving alike.
For athlete *a* on event day *d*, the baseline set is the athlete's week-0 values
(`v_w0`, the 7 days before each earlier event day) over event days in **d−365 … d−28**. For
each of the six weekly variables v ∈ {sessions, rest_days, km, max_km_day, alt_hours,
strength}:

| Feature | Definition |
|---|---|
| `base_v` (x6) | mean of v_w0 over the baseline set |
| `z_v_w{0,1,2}` (x18) | (v_w − `base_v`) / max(SD of v_w0 over the baseline set, floor_v), clipped to [−5, 5] |

floor_v (avoids dividing by ~0 for athletes who never vary): sessions 1, rest_days 1, km 5,
max_km_day 2, alt_hours 0.5, strength 0.5.

**Too little history** (< 28 baseline values): `base_v` = mean of (v_w0, v_w1, v_w2) and every
`z_v_w*` = 0, i.e. "assume this is your normal". No "has baseline" indicator is a feature.

Not used: zones, exertion, training success, recovery (FitFusion has no equivalent), the
dataset's `rel total kms` columns, previous-injury timing (leaks, round 2 Amendment 1).

## Candidates (11 configurations, nested selection exactly as round 2)

Feature set `WEEK+REL` (46 features) for all:

| Family | Grid |
|---|---|
| Logistic regression (standardised, L2, unweighted) | C ∈ {0.01, 0.1, 1} |
| XGBoost (lr 0.03, subsample 0.8, colsample 0.8, min_child_weight 20, scale_pos_weight) | depth {1, 2, 3} x trees {100, 300} |
| Bagged XGBoost (Lövdal-style): 10 bags, each = all positives + 5x as many negatives drawn without replacement (bag seed = 42 + bag), mean of the bags' probabilities; lr 0.03, subsample 0.8, colsample 0.8, min_child_weight 5, 100 trees | depth {2, 3} |

Inner selection by pooled out-of-fold ROC-AUC over athlete-grouped
`StratifiedGroupKFold(5, shuffle=True, random_state=42)`; ties (4 decimals) go to the earlier
row of the grid (LR, then the smaller C / shallower / fewer trees). The winner is refitted on
the outer training fold and Platt-calibrated on its inner out-of-fold scores.

## Outer evaluation (primary)

Unchanged from round 2: `StratifiedGroupKFold(5, shuffle=True)` by athlete, seeds 42–46;
primary metric = ROC-AUC of each row's mean out-of-fold calibrated probability, 95% CI from an
athlete-cluster bootstrap (2,000 resamples, seed 42). Also reported: per-repeat AUC, PR-AUC,
Brier, calibration slope/intercept, outer-fold winners, lift of the p90 flag with its CI.

**Comparators on the same outer folds (paired bootstrap differences):**

1. **Round 2 as served**: XGBoost depth 2 x 100 on `WEEK` (the configuration in
   `models/injury_load_round2.pkl`). This configuration was chosen on all 74 athletes, which
   flatters the comparator, so the comparison is conservative.
2. Week 0 only (logistic regression, C = 1, balanced), as in round 2.
3. Rule: sessions last week; rule: ACWR (km); prevalence.

## Leakage screens (before results are accepted)

1. Univariate ROC-AUC of every feature; any single feature at max(AUC, 1 − AUC) ≥ 0.75 stops
   the analysis.
2. Reported, not a stop rule: injury rate among rows without a baseline vs with one, and the
   candidate's AUC restricted to rows with a baseline (it should not fall if the gain is real
   and not an artefact of the no-baseline rows).

## Serving rule (fixed now)

Round 3 replaces round 2 **if and only if both hold**:

1. the lower bound of the 95% CI of the primary ROC-AUC is above 0.55 (round 2's bar), **and**
2. the lower bound of the 95% CI of (candidate − round 2 as served) is **above 0**.

Otherwise round 2 keeps serving unchanged and round 3 is reported as a negative result.

`overall_elevated` threshold and `relative_risk` as in round 2 (p90 of the final model's
out-of-fold calibrated probabilities; probability / training prevalence).

## Secondary (not fresh)

As round 2: trained without round 1's 14 test athletes, scored on them.

## Serving changes if it passes

- `POST /predict/injury-risk` accepts up to 372 days in `recent_days` (oldest first, ending
  yesterday): the last 21 give `WEEK`, and each calendar day d′ in −365…−28 contributes the
  summary of its 7 preceding days (d′−7…d′−1) to the baseline. Every calendar day counts (the app has no missing
  rows); fewer than 28 baseline days → the "too little history" rule above, listed in
  `imputed`. Fewer than 21 days → `overall_risk: null`, as now.
- The Next.js history read (`lib/ml-service/history.ts`) sends the longer window.
- Region rules, levels, pain holds, exercise stripping and the fallback contract are unchanged.
