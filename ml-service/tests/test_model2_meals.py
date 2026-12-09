"""Model 2 — hybrid meal recommender: loading, ranking, cold start, safety.

Runs against models/meal_catalog.pkl and models/meal_hybrid_serving.pkl and
skips when they are missing. Liked-recipe histories here are picked from the
catalog for the test, not taken from a real user.
"""

from __future__ import annotations

import json
import os

os.environ.setdefault("ML_SERVICE_API_KEY", "test-key")

import numpy as np  # noqa: E402
import pytest  # noqa: E402
import scipy.sparse as sp  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.config import settings  # noqa: E402
from app.main import app  # noqa: E402
from app.meal_hybrid import fold_in, score  # noqa: E402
from app.model_registry import registry  # noqa: E402

settings.ML_SERVICE_API_KEY = "test-key"
client = TestClient(app)
AUTH = {"Authorization": "Bearer test-key"}

DAY = {"meals": [{"slot": "breakfast", "kcal_target": 730, "min_protein_g": 15},
                 {"slot": "lunch", "kcal_target": 1023, "min_protein_g": 25},
                 {"slot": "dinner", "kcal_target": 877, "min_protein_g": 25},
                 {"slot": "snack", "kcal_target": 292}],
       "per_meal": 5}


@pytest.fixture(scope="module", autouse=True)
def loaded():
    registry.load_all()
    if registry.recommender is None or registry.meal_hybrid is None:
        pytest.skip(f"Model 2 artifacts missing: {registry.errors}")


def catalog():
    return registry.recommender["catalog"]


def history(n=5, **flags):
    """n catalog recipes (most popular first) matching the given dietary flags."""
    frame = catalog()
    for flag, value in flags.items():
        frame = frame[frame[flag] == value]
    return [int(x) for x in frame["recipe_id"].head(n)]


def post(**overrides):
    response = client.post("/recommend", json={**DAY, **overrides}, headers=AUTH)
    assert response.status_code == 200, response.text
    return response.json()


def ids(body):
    return [r["recipe_id"] for m in body["meals"] for r in m["recipes"]]


# ── artifact ───────────────────────────────────────────────────────────────────
def test_artifact_is_consistent_with_the_evaluation():
    b = registry.meal_hybrid
    n = len(b["ids"])
    assert np.all(np.diff(b["ids"]) > 0)  # sorted, unique: searchsorted relies on it
    assert b["factors"].shape[0] == b["tfidf"].shape[0] == len(b["popularity"]) == n
    report = json.loads((registry.model_dir / "reports" / "meal_hybrid.json").read_text(encoding="utf-8"))
    assert report["hybrid_served"] is True
    assert b["weights"] == report["selected_weights"]


def test_fold_in_equals_the_training_als_user_step():
    from training.train_meal_recommender import als_half

    b = registry.meal_hybrid
    rows = np.flatnonzero(b["has_factor"])[:7]
    reg = float((b["gram"] - b["factors"][b["has_factor"]].T @ b["factors"][b["has_factor"]])[0, 0])
    R = sp.csr_matrix((np.ones(len(rows), dtype=np.float32), (np.zeros(len(rows), int), rows)),
                      shape=(1, len(b["ids"])))
    expected = als_half(R, b["factors"], b["alpha"], reg)[0]
    np.testing.assert_allclose(fold_in(b, rows), expected, rtol=2e-3, atol=2e-4)


# ── cold start ─────────────────────────────────────────────────────────────────
def test_no_history_is_cold_start_popularity():
    body = post()
    assert body["cold_start"] is True
    assert body["method"].startswith("popularity")
    for meal in body["meals"]:
        likes = [r["likes_last_year"] for r in meal["recipes"]]
        assert likes == sorted(likes, reverse=True)


def test_unknown_history_ids_still_cold_start():
    body = post(liked_recipe_ids=[-1, 999_999_999])
    assert body["cold_start"] is True and body["history_used"] == []


# ── hybrid ranking ─────────────────────────────────────────────────────────────
def test_history_switches_to_the_hybrid_with_a_breakdown():
    liked = history(5)
    body = post(liked_recipe_ids=liked)
    assert body["cold_start"] is False
    assert body["method"] == "hybrid_popularity_als_content"
    assert set(body["history_used"]) == set(liked)
    for meal in body["meals"]:
        for r in meal["recipes"]:
            assert set(r["score_breakdown"]) == {"popularity", "als", "text"}
            assert all(0 <= v <= 1 for v in r["score_breakdown"].values())


def test_breakdown_adds_up_and_ranking_follows_it():
    body = post(liked_recipe_ids=history(5))
    for meal in body["meals"]:
        totals = [sum(r["score_breakdown"].values()) for r in meal["recipes"]]
        assert totals == sorted(totals, reverse=True)


def test_scores_match_the_inference_module():
    liked = history(5)
    s = score(registry.meal_hybrid, liked)
    b = registry.meal_hybrid
    w = b["weights"]
    expected = w["popularity"] * s.signals["popularity"] + w["als"] * s.signals["als"] + w["text"] * s.signals["text"]
    np.testing.assert_allclose(s.blended, expected, atol=1e-6)


def test_eaten_recipes_are_not_recommended_again():
    liked = history(20)
    assert not set(ids(post(liked_recipe_ids=liked))) & set(liked)


def test_different_histories_give_different_recommendations():
    sweet = history(8, course_desserts=True)
    savoury = history(8, course_main_dish=True, course_desserts=False)
    assert ids(post(liked_recipe_ids=sweet)) != ids(post(liked_recipe_ids=savoury))


# ── safety: the hybrid never overrides the filters ─────────────────────────────
@pytest.mark.parametrize("restriction,flag", [("vegetarian", "is_vegetarian"), ("vegan", "is_vegan"),
                                              ("gluten_free", "is_gluten_free")])
def test_dietary_filters_hold_with_a_meat_heavy_history(restriction, flag):
    meaty = history(10, is_vegetarian=False)
    body = post(liked_recipe_ids=meaty, dietary_restrictions=[restriction])
    allowed = set(catalog().loc[catalog()[flag], "recipe_id"].astype(int))
    got = ids(body)
    assert got and set(got) <= allowed


def test_calorie_bands_hold_with_history():
    body = post(liked_recipe_ids=history(5))
    for meal in body["meals"]:
        for r in meal["recipes"]:
            assert meal["kcal_min"] <= r["kcal"] <= meal["kcal_max"]


def test_unverifiable_restriction_still_returns_nothing():
    body = post(liked_recipe_ids=history(5), dietary_restrictions=["halal"])
    assert ids(body) == [] and body["unsupported_restrictions"] == ["halal"]


# ── invalid input ──────────────────────────────────────────────────────────────
@pytest.mark.parametrize("bad", [list(range(501)), ["abc"], "123"])
def test_invalid_history_is_rejected(bad):
    response = client.post("/recommend", json={**DAY, "liked_recipe_ids": bad}, headers=AUTH)
    assert response.status_code == 422


# ── catalog-v2: cuisine preference, side dishes, macros ──────────────────────

def test_cuisine_preference_puts_indian_first_without_breaking_restrictions():
    if "cuisine" not in catalog():
        pytest.skip("catalog predates catalog-v2")
    out = post(cuisine="indian", dietary_restrictions=["vegetarian"], per_meal=5)
    lunch = next(m for m in out["meals"] if m["slot"] == "lunch")
    assert lunch["recipes"], "no lunch recipes"
    assert all(r["cuisine"] == "indian" for r in lunch["recipes"])
    vegetarian = set(catalog().loc[catalog()["is_vegetarian"], "recipe_id"])
    for meal in out["meals"]:
        assert all(r["recipe_id"] in vegetarian for r in meal["recipes"])


def test_no_cuisine_keeps_the_original_ranking():
    plain = post()
    any_ = post(cuisine="any")
    assert [r["recipe_id"] for m in plain["meals"] for r in m["recipes"]] == [
        r["recipe_id"] for m in any_["meals"] for r in m["recipes"]
    ]


def test_side_slot_returns_side_dishes_with_macros_and_ingredients():
    if "course_side_dishes" not in catalog():
        pytest.skip("catalog predates catalog-v2")
    out = post(meals=[{"slot": "lunch", "kcal_target": 600}, {"slot": "side", "kcal_target": 200}])
    side = out["meals"][1]["recipes"]
    assert side, "no side dishes"
    sides = catalog().set_index("recipe_id")
    for r in side:
        row = sides.loc[r["recipe_id"]]
        assert row["course_side_dishes"] or row["course_salads"] or row["course_soups_stews"]
        assert r["carbs_g"] is not None and r["fat_g"] is not None and r["ingredients"]
        # 4P + 4C + 9F stays near the recipe's kcal (Food.com %DV -> grams)
        est = 4 * r["protein_g"] + 4 * r["carbs_g"] + 9 * r["fat_g"]
        assert abs(est - r["kcal"]) <= max(60, 0.35 * r["kcal"])
    # sides never repeat the main's recipes
    assert not {r["recipe_id"] for r in side} & {r["recipe_id"] for r in out["meals"][0]["recipes"]}


# ── macro balance (PROTOCOL_MACRO_BALANCE.md; opt-in) ─────────────────────────

def _fat_share(r):
    total = 4 * r["protein_g"] + 4 * (r["carbs_g"] or 0) + 9 * (r["fat_g"] or 0)
    return 9 * (r["fat_g"] or 0) / total if total else 1.0


def test_macro_balance_puts_lower_fat_recipes_first_and_is_off_by_default():
    if "fat_g" not in catalog():
        pytest.skip("catalog predates catalog-v2")
    off = post(per_meal=10)
    on = post(per_meal=10, macro_balance=True)
    assert ids(off) == ids(post(per_meal=10, macro_balance=False))
    for meal in on["meals"]:
        shares = [_fat_share(r) <= 0.35 + 1e-9 for r in meal["recipes"]]
        # balanced recipes form a prefix (a re-ranking, not a filter)
        assert shares == sorted(shares, reverse=True), meal["slot"]
    fat_on = sum(_fat_share(r) for m in on["meals"] for r in m["recipes"])
    fat_off = sum(_fat_share(r) for m in off["meals"] for r in m["recipes"])
    assert fat_on < fat_off


def test_macro_balance_keeps_cuisine_as_the_outer_tier():
    if "cuisine" not in catalog():
        pytest.skip("catalog predates catalog-v2")
    out = post(cuisine="indian", macro_balance=True, per_meal=10)
    lunch = next(m for m in out["meals"] if m["slot"] == "lunch")["recipes"]
    indian = [r["cuisine"] == "indian" for r in lunch]
    assert indian == sorted(indian, reverse=True)


# ── Indian preference (2026-12-09) ───────────────────────────────────────────
INDIAN_DAY = {"meals": [{"slot": "breakfast", "kcal_target": 650}, {"slot": "lunch", "kcal_target": 650},
                        {"slot": "side", "kcal_target": 217}, {"slot": "dinner", "kcal_target": 488},
                        {"slot": "side", "kcal_target": 162}], "per_meal": 10, "cuisine": "indian"}


def test_indian_preference_never_serves_beef_or_pork():
    from app.routers.recommend import INDIA_EXCLUDED

    for liked in ([], history(20)):
        recipes = [r for m in post(**INDIAN_DAY, liked_recipe_ids=liked)["meals"] for r in m["recipes"]]
        assert recipes
        for r in recipes:
            assert not INDIA_EXCLUDED.search(r["name"]), r["name"]
            assert not any(INDIA_EXCLUDED.search(i) for i in r["ingredients"]), (r["name"], r["ingredients"])


def test_indian_preference_fills_every_slot_with_indian_dishes():
    meals = post(**INDIAN_DAY)["meals"]
    for m in meals:
        indian = sum(r["cuisine"] == "indian" for r in m["recipes"])
        assert indian >= 7, (m["slot"], [r["name"] for r in m["recipes"]])


def test_indian_breakfast_servings_scale_kcal_and_macros():
    from app.routers.recommend import with_servings

    frame = catalog()[catalog()["kcal"].between(200, 260)].head(3)
    scaled = with_servings(frame, 650)
    assert list(scaled["servings"]) == [3, 3, 3] or all(scaled["servings"] >= 2)
    assert np.allclose(scaled["kcal"].to_numpy(), frame["kcal"].to_numpy() * scaled["servings"].to_numpy())
    assert np.allclose(scaled["protein_g"].to_numpy(), frame["protein_g"].to_numpy() * scaled["servings"].to_numpy())
    breakfast = post(**INDIAN_DAY)["meals"][0]["recipes"]
    assert any(r["servings"] > 1 for r in breakfast)
    assert all(650 * 0.5 <= r["kcal"] <= 650 * 1.5 for r in breakfast)


def test_indian_preference_keeps_vegetarian_and_gluten_free_filters():
    flags = catalog().set_index("recipe_id")
    for restriction, flag in (("vegetarian", "is_vegetarian"), ("gluten_free", "is_gluten_free")):
        for m in post(**INDIAN_DAY, dietary_restrictions=[restriction])["meals"]:
            assert all(bool(flags.loc[r["recipe_id"], flag]) for r in m["recipes"]), restriction


def test_indian_preference_puts_recognisable_dishes_first():
    from app.routers.recommend import INDIAN_DISH_NAMES

    meals = post(**INDIAN_DAY, liked_recipe_ids=history(30))["meals"]
    for m in meals[1:]:  # lunch, sides, dinner
        known = sum(bool(INDIAN_DISH_NAMES.search(r["name"])) for r in m["recipes"][:7])
        assert known >= 6, (m["slot"], [r["name"] for r in m["recipes"][:7]])
