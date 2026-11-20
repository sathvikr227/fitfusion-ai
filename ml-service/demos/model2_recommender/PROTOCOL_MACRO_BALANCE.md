# Model 2 — macro-balance preference (pre-registered)

Written 2026-11-20, before the variant below was scored. The owner asked to improve model
performance and delegated the decisions ("u decide everything", 2026-11-20).

## What is already known

- Served recipes are fat-heavy. Across the catalog, the median recipe takes 44% of its
  calories from fat (main dishes 44%, breakfast 41%, sides 42%), and only about a third of
  recipes are at or below 35%, the upper end of the adult range for fat in the
  Dietary Reference Intakes (20–35% of energy). A generated week averaged about 49% fat.
  (Computed from the catalog only, with no ratings and no model.)
- The served ranking is the hybrid (0.5 popularity + 0.25 ALS + 0.25 ingredient TF-IDF),
  Recall@10 0.0235 on the 2014–2017 rolling test (`models/reports/meal_hybrid.json`).

## The variant

`macro_balance`: inside each meal slot's calorie band, recipes whose fat share of energy
(9·fat / (4·protein + 4·carbs + 9·fat), grams from Food.com %DV x pre-2016 FDA daily values)
is **≤ 0.35** come first; each tier keeps the hybrid order. A cuisine preference, when set,
stays the outer tier (cuisine & balanced, cuisine, balanced, the rest). Dietary filters are
unchanged. It is a re-ranking, not a filter: a slot with too few balanced recipes is filled
from the rest.

## Measurements

**A. Nutrition of what is served (primary).** For three fixed profiles, calling the endpoint
code directly with no history (cold start): (1) 2,000 kcal, 4 meals with sides, no
restriction; (2) the same, vegetarian; (3) the same, cuisine = indian. Outcome = the
energy-weighted fat share over all returned recipes (10 per slot), off vs on; also carbs and
protein shares.

**B. Recommendation accuracy (guardrail).** The hybrid's rolling test, 2014–2017, exactly as
`train_meal_hybrid.py` (same splits, weights, relevance = rating ≥ 4), with the tier applied to
the whole-catalog ranking. Recall@10 (primary guardrail), NDCG@10; paired difference with the
user-resampling bootstrap of `evaluate_meal_rolling.cluster_bootstrap`.

## Decision rule (fixed now)

The plan generator turns `macro_balance` on by default **iff**
1. in A, the fat share falls to ≤ 0.35 for at least two of the three profiles, and
2. in B, the Recall@10 loss is no more than 25% of the hybrid's Recall@10 (point estimate).

The 25% guardrail exists so a healthier menu cannot quietly become a list nobody would choose;
healthy-eating guidance is a product requirement, like the dietary flags, which also cost
recall and were never held to a recall bar. If either condition fails, the option stays in the
API, defaults to off, and the result is reported.
