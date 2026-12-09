"""Model 2 — macro-balance preference (demos/model2_recommender/PROTOCOL_MACRO_BALANCE.md).

A. Nutrition of what /recommend serves for three fixed profiles, macro_balance off vs on.
B. Guardrail: the hybrid's rolling test 2014-2017 (as train_meal_hybrid.py) with the
   balance tier applied to the whole-catalog ranking; Recall@10 / NDCG@10, paired bootstrap.

    .venv/Scripts/python.exe -m training.evaluate_meal_macro_balance     # ~20-40 minutes

Writes models/reports/meal_macro_balance.json.
"""

from __future__ import annotations

import json
import time

import numpy as np
import pandas as pd

from training.common import REPORT_DIR, banner, write_report
from training.data_foodcom import LIKES_PATH, RECIPES_PATH, make_split
from training.evaluate_meal_rolling import cluster_bootstrap
from training.train_meal_hybrid import K, SIGNALS, TEST_YEARS, BATCH, build_signals, normalise
from training.train_meal_recommender import build_context

FAT_SHARE_MAX = 0.35
FAT_DV_G, CARBS_DV_G = 65.0, 300.0  # pre-2016 FDA daily values, as build_meal_catalog.py
TIER_BONUS = 10.0  # larger than any blended score (each signal is normalised to [0, 1])
GUARDRAIL_RELATIVE_LOSS = 0.25

DAY_2000 = [
    {"slot": "breakfast", "kcal_target": 500}, {"slot": "lunch", "kcal_target": 525},
    {"slot": "side", "kcal_target": 175}, {"slot": "dinner", "kcal_target": 450},
    {"slot": "side", "kcal_target": 150}, {"slot": "snack", "kcal_target": 200},
]
PROFILES = {
    "2000 kcal, no restriction": {},
    "2000 kcal, vegetarian": {"dietary_restrictions": ["vegetarian"]},
    "2000 kcal, indian cuisine": {"cuisine": "indian"},
}


def served_nutrition() -> dict:
    from fastapi.testclient import TestClient

    from app.config import settings
    from app.main import app
    from app.model_registry import registry

    registry.load_all()
    settings.ML_SERVICE_API_KEY = settings.ML_SERVICE_API_KEY or "eval-key"
    client = TestClient(app)
    auth = {"Authorization": f"Bearer {settings.ML_SERVICE_API_KEY}"}
    out = {}
    for name, extra in PROFILES.items():
        out[name] = {}
        for balance in (False, True):
            body = client.post("/recommend", headers=auth, json={
                "meals": [{**m, "min_protein_g": 0} for m in DAY_2000], "per_meal": 10,
                "macro_balance": balance, **extra}).json()
            recipes = [r for m in body["meals"] for r in m["recipes"]]
            p = sum(4 * r["protein_g"] for r in recipes)
            c = sum(4 * (r["carbs_g"] or 0) for r in recipes)
            f = sum(9 * (r["fat_g"] or 0) for r in recipes)
            total = p + c + f
            out[name]["on" if balance else "off"] = {
                "recipes": len(recipes),
                "fat_share": round(f / total, 4), "carbs_share": round(c / total, 4), "protein_share": round(p / total, 4),
                "balanced_recipes_share": round(float(np.mean([9 * (r["fat_g"] or 0) / max(
                    4 * r["protein_g"] + 4 * (r["carbs_g"] or 0) + 9 * (r["fat_g"] or 0), 1e-9) <= FAT_SHARE_MAX
                    for r in recipes])), 4),
                "mean_likes_last_year": round(float(np.mean([r["likes_last_year"] for r in recipes])), 2),
            }
            print(f"  {name:28s} balance {'on ' if balance else 'off'}: {out[name]['on' if balance else 'off']}")
    return out


def balanced_mask(recipes: pd.DataFrame, catalog_ids: np.ndarray) -> np.ndarray:
    r = recipes.set_index("recipe_id").loc[catalog_ids]
    fat = r["fat_pdv"].astype(float).clip(lower=0) * FAT_DV_G / 100 * 9
    carbs = r["carbs_pdv"].astype(float).clip(lower=0) * CARBS_DV_G / 100 * 4
    protein = r["protein_g"].astype(float).clip(lower=0) * 4
    total = (fat + carbs + protein).to_numpy()
    share = np.where(total > 0, fat.to_numpy() / np.where(total > 0, total, 1), 1.0)
    return share <= FAT_SHARE_MAX


def ranking_metrics(ctx, models, weights, bonus: np.ndarray | None) -> pd.DataFrame:
    discounts = 1.0 / np.log2(np.arange(2, K + 2))
    rec, ndcg = [], []
    for start in range(0, len(ctx.eval_users), BATCH):
        rows = ctx.eval_users[start:start + BATCH]
        signals = {s: normalise(models[s].score(rows)) for s in SIGNALS}
        scores = sum(w * signals[s] for s, w in zip(SIGNALS, weights) if w)
        if bonus is not None:
            scores = scores + bonus
        for b in range(len(rows)):
            seen = ctx.seen_catalog[start + b]
            if len(seen):
                scores[b, seen] = -np.inf
        top = np.argpartition(-scores, K, axis=1)[:, :K]
        order = np.argsort(-np.take_along_axis(scores, top, axis=1), axis=1, kind="stable")
        top = np.take_along_axis(top, order, axis=1)
        for b in range(len(rows)):
            truth = ctx.truth[start + b]
            relevant = np.isin(top[b], truth)
            n_rel = min(len(truth), K)
            rec.append(relevant.sum() / n_rel)
            ndcg.append((discounts * relevant).sum() / discounts[:n_rel].sum())
    return pd.DataFrame({"recall": rec, "ndcg": ndcg})


def main() -> None:
    started = time.time()
    banner("Model 2 — macro-balance preference (PROTOCOL_MACRO_BALANCE.md)")
    print("\n[A] nutrition of served recipes (cold start)")
    nutrition = served_nutrition()

    print("\n[B] guardrail: rolling test 2014-2017 with the balance tier")
    weights_map = json.loads((REPORT_DIR / "meal_hybrid.json").read_text(encoding="utf-8"))["selected_weights"]
    weights = tuple(weights_map[s] for s in SIGNALS)
    recipes = pd.read_pickle(RECIPES_PATH)
    likes = pd.read_pickle(LIKES_PATH)
    frames = []
    for year in TEST_YEARS:
        ctx = build_context(make_split(likes, recipes, f"{year}-01-01", f"{year + 1}-01-01", str(year)), recipes)
        models = build_signals(ctx, recipes)
        bonus = np.where(balanced_mask(recipes, ctx.catalog_ids), TIER_BONUS, 0.0).astype(np.float32)
        base = ranking_metrics(ctx, models, weights, None)
        tier = ranking_metrics(ctx, models, weights, bonus)
        frame = pd.DataFrame({"year": year, "user_id": ctx.users[ctx.eval_users].to_numpy(),
                              "hybrid": base["recall"], "hybrid_balanced": tier["recall"],
                              "hybrid_ndcg": base["ndcg"], "hybrid_balanced_ndcg": tier["ndcg"]})
        frames.append(frame)
        print(f"    {year}: {len(frame)} user-years  hybrid {frame['hybrid'].mean():.4f}  "
              f"balanced {frame['hybrid_balanced'].mean():.4f}  ({time.time() - started:.0f}s)", flush=True)
        del models, ctx
    pooled = pd.concat(frames, ignore_index=True)
    recall = cluster_bootstrap(pooled, "hybrid_balanced", "hybrid")
    ndcg = cluster_bootstrap(pooled, "hybrid_balanced_ndcg", "hybrid_ndcg")
    accuracy = {
        "user_years": int(len(pooled)),
        "hybrid_recall_at_10": round(float(pooled["hybrid"].mean()), 5),
        "balanced_recall_at_10": round(float(pooled["hybrid_balanced"].mean()), 5),
        "hybrid_ndcg_at_10": round(float(pooled["hybrid_ndcg"].mean()), 5),
        "balanced_ndcg_at_10": round(float(pooled["hybrid_balanced_ndcg"].mean()), 5),
        "recall_difference": recall, "ndcg_difference": ndcg,
    }
    print(f"    pooled: {accuracy}")

    relative_loss = -recall["difference"] / accuracy["hybrid_recall_at_10"]
    profiles_ok = sum(v["on"]["fat_share"] <= FAT_SHARE_MAX for v in nutrition.values())
    default_on = profiles_ok >= 2 and relative_loss <= GUARDRAIL_RELATIVE_LOSS
    decision = {
        "rule": "default on iff fat share <= 0.35 for >= 2 of 3 profiles and Recall@10 loss <= 25% of the hybrid's",
        "profiles_at_or_below_35pct_fat": profiles_ok,
        "recall_relative_loss": round(float(relative_loss), 4),
        "default_on": bool(default_on),
    }
    print(f"\n[decision] {decision}")
    write_report("meal_macro_balance", {
        "protocol": "demos/model2_recommender/PROTOCOL_MACRO_BALANCE.md (3a71040, before scoring)",
        "fat_share_max": FAT_SHARE_MAX, "profiles": PROFILES, "day": DAY_2000,
        "served_nutrition": nutrition, "ranking_guardrail": accuracy, "decision": decision,
        "runtime_seconds": round(time.time() - started),
    })


if __name__ == "__main__":
    main()
