"""Stage 2 — POST /recommend (meal recommendations from real recipes).

For each requested meal slot, returns Food.com recipes that pass the user's
dietary restrictions and fit the slot's calorie band, ranked by the hybrid:

    0.5·popularity + 0.25·ALS (collaborative) + 0.25·ingredient/tag TF-IDF (content)

The personal signals come from `liked_recipe_ids` (plan meals the user ate).
Without history the ranking is popularity — the cold-start strategy, and the
behaviour when the hybrid artifact is not loaded.

Why this blend: chosen on 2012-13, then tested once on 2014-2017 (9,146
user-years); it beat popularity on Recall@10, 0.0235 vs 0.0198, CI of the
difference [+0.0016, +0.0057]. Pure ALS lost to popularity in the same test.
See training/train_meal_hybrid.py and app/meal_hybrid.py.

Safety: dietary flags are ingredient-based and manually audited. A restriction
the flags cannot verify (halal, kosher, pescatarian, low sodium, ...) returns no
recipes at all rather than recipes that might violate it.
"""

from __future__ import annotations

import logging
import re

import numpy as np
import pandas as pd
from fastapi import APIRouter, Depends

from ..auth import require_bearer
from ..meal_hybrid import explain
from ..meal_hybrid import score as hybrid_score
from ..model_registry import ModelRegistry, get_registry
from ..schemas import MealRecommendation, RecommendedRecipe, RecommendRequest, RecommendResponse

log = logging.getLogger("ml-service.recommend")
router = APIRouter(tags=["recommend"])

# Restriction (as normalised from the profile) → catalog flag that must be True.
RESTRICTION_FLAGS = {
    "vegetarian": "is_vegetarian",
    "vegan": "is_vegan",
    "eggetarian": "is_eggetarian",
    "dairy_free": "is_dairy_free",
    "lactose_free": "is_dairy_free",
    "lactose_intolerant": "is_dairy_free",
    "gluten_free": "is_gluten_free",
    "celiac": "is_gluten_free",
    "nut_free": "is_nut_free",
    "nut_allergy": "is_nut_free",
}
# Profile values that mean "no restriction".
NO_RESTRICTION = {"", "none", "no", "non_vegetarian", "nonvegetarian", "non_veg", "omnivore", "anything"}

# Food.com course tags that qualify a recipe for each meal slot.
SLOT_COURSES = {
    "breakfast": ["course_breakfast"],
    "lunch": ["course_main_dish", "course_salads", "course_soups_stews"],
    "dinner": ["course_main_dish"],
    "snack": ["course_snacks", "course_appetizers"],
    "side": ["course_side_dishes", "course_salads", "course_soups_stews"],
}
SLOTS_EXCLUDING_DESSERTS = {"lunch", "dinner", "side"}
# Breads (pizza dough, focaccia) are fine for breakfast or a snack, not as lunch or dinner.
SLOTS_EXCLUDING_BREADS = {"lunch", "dinner"}

# Ingredients that are hard to find or rarely eaten in an Indian home kitchen
# (beef, pork, alcohol, US convenience foods, imported cheeses and produce).
# With the Indian preference, recipes needing any of these rank last, so the
# week is Indian dishes first, then everyday food that is easy to cook in
# India (a chicken salad, an omelette, oats), never "Curry Chicken With
# Applesauce" or bacon breakfasts. Added 2026-12-09 after user review.
# Never served with the Indian preference: beef and pork are not Indian staples.
INDIA_EXCLUDED = re.compile(
    r"\b(?:beef|steak|veal|brisket|hamburger|corned beef|pork|bacon|ham|prosciutto|pancetta|pepperoni|salami|"
    r"sausages?|chorizo|kielbasa|hot dogs?|lard)\b",
    re.IGNORECASE,
)
INDIA_UNAVAILABLE = re.compile(
    r"\b(?:turkey|venison|bison|duck|goose|rabbit|lobster|crawfish|clams?|"
    r"wine|sherry|beer|bourbon|rum|brandy|vodka|whiskey|liqueur|sake|mirin|"
    r"velveeta|american cheese|monterey jack|swiss cheese|provolone|gruyere|brie|goat cheese|blue cheese|"
    r"romano|fontina|gorgonzola|havarti|colby|jarlsberg|"
    r"cream of (?:mushroom|chicken|celery) soup|soup mix|taco seasoning|cajun seasoning|poultry seasoning|"
    r"bisquick|cool whip|marshmallows?|half-and-half|shortening|grits|"
    r"maple syrup|molasses|pecans?|cranberr(?:y|ies)|applesauce|sauerkraut|kalamata|"
    r"butternut squash|yellow squash|asparagus|leeks?|rhubarb|artichokes?|collard|kale|brussels sprouts|"
    r"salmon|halibut|cod fillets?|tilapia|anchov(?:y|ies))\b",
    re.IGNORECASE,
)
INDIAN_CUISINES = {"indian", "south_asian"}
# Dish names an Indian user recognises. With the Indian preference these rank
# first among Indian recipes; Food.com titles like "Terry's Honey Curry
# Chicken" or "Spiced Sour Surprise Onion N Yogurt" come after them.
INDIAN_DISH_NAMES = re.compile(
    r"\b(?:dal|dhal|daal|dahl|sambar|sambhar|rasam|biryani|biriyani|pulao|pilau|khichdi|khichri|chole|chana|channa|"
    r"rajma|aloo|gobi|bhindi|baingan|bharta|palak|saag|matar|mutter|paneer|korma|kurma|tikka|tandoori|vindaloo|"
    r"rogan josh|keema|kheema|kadhi|karahi|kadai|jeera|raita|kachumber|kachoomber|koshimbir|poriyal|thoran|"
    r"sabzi|subzi|bhaji|upma|poha|dosa|idli|uttapam|paratha|roti|chapati|naan|puri|thepla|dhokla|pongal|"
    r"akuri|bhurji|masala|makhani|butter chicken|lemon rice|curd rice|tamarind rice|bisi bele|avial|kootu|"
    r"moong|masoor|toor|urad)\b",
    re.IGNORECASE,
)
# Indian breakfast dishes Food.com files under other courses (main dish,
# breads, snacks): with the Indian preference they join the breakfast pool.
INDIAN_BREAKFAST = re.compile(
    r"\b(?:dosas?|dosai|idlis?|idly|upma|uppuma|upittu|poha|parathas?|paranthas?|uttapams?|uthappams?|chillas?|"
    r"cheelas?|pongal|theplas?|appams?|pesarattu|dhokla|vadas?|bhurji|sabudana|dalia|puris?|pooris?|akuri|"
    r"omelets?|omelettes?)\b",
    re.IGNORECASE,
)


_INDIA_FLAGS: dict[int, tuple[pd.DataFrame, pd.DataFrame]] = {}


def india_flags(catalog: pd.DataFrame) -> pd.DataFrame:
    """Per recipe_id: `excluded` (beef or pork in the name or ingredients) and
    `accessible` (no hard-to-find ingredient). Computed once per catalog and
    cached; the registry warms it at startup so requests stay fast."""
    cached = _INDIA_FLAGS.get(id(catalog))
    if cached is not None and cached[0] is catalog:
        return cached[1]
    joined = catalog["ingredients"].map(lambda items: " | ".join(str(i) for i in (items or [])))
    names = catalog["name"].astype(str)
    flags = pd.DataFrame(
        {
            "excluded": (joined.str.contains(INDIA_EXCLUDED) | names.str.contains(INDIA_EXCLUDED)).to_numpy(),
            "accessible": (~joined.str.contains(INDIA_UNAVAILABLE)).to_numpy(),
            "known": names.str.contains(INDIAN_DISH_NAMES).to_numpy(),
        },
        index=catalog["recipe_id"].to_numpy(),
    )
    _INDIA_FLAGS[id(catalog)] = (catalog, flags)
    return flags


def india_excluded(frame: pd.DataFrame, flags: pd.DataFrame) -> np.ndarray:
    """True for recipes with beef or pork in their ingredients or name."""
    return flags["excluded"].reindex(frame["recipe_id"].to_numpy(), fill_value=True).to_numpy(dtype=bool)


FAT_SHARE_MAX = 0.35      # upper end of the adult fat range (20-35% of energy)
KCAL_BAND = 0.25          # ±25% around the slot target
KCAL_BAND_WIDENED = 0.50  # used when the tight band has too few recipes


def canonical_restrictions(raw: list[str]) -> tuple[list[str], list[str]]:
    """Split profile restrictions into (supported, unsupported) canonical keys."""
    supported, unsupported = [], []
    for entry in raw:
        key = re.sub(r"[^a-z]+", "_", str(entry or "").lower()).strip("_")
        if key in NO_RESTRICTION:
            continue
        target = supported if key in RESTRICTION_FLAGS else unsupported
        if key not in target:
            target.append(key)
    return supported, unsupported


def candidates_for(catalog: pd.DataFrame, slot: str, restrictions: list[str], min_protein: float,
                   excluded: set[int]) -> pd.DataFrame:
    courses = [c for c in SLOT_COURSES[slot] if c in catalog]
    if not courses:  # e.g. "side" against a catalog built before catalog-v2
        return catalog.iloc[0:0]
    mask = catalog[courses].any(axis=1)
    if slot in SLOTS_EXCLUDING_DESSERTS:
        mask &= ~catalog["course_desserts"]
    if slot in SLOTS_EXCLUDING_BREADS and "course_breads" in catalog:
        mask &= ~catalog["course_breads"]
    for key in restrictions:
        mask &= catalog[RESTRICTION_FLAGS[key]]
    if min_protein > 0:
        mask &= catalog["protein_g"] >= min_protein
    if excluded:
        mask &= ~catalog["recipe_id"].isin(excluded)
    return catalog[mask]


def candidates_for_any_course(catalog: pd.DataFrame, restrictions: list[str], min_protein: float,
                              excluded: set[int]) -> pd.DataFrame:
    """Recipes from any course except desserts and drinks, with the same hard filters."""
    mask = ~catalog["course_desserts"]
    if "course_beverages" in catalog:
        mask &= ~catalog["course_beverages"]
    for key in restrictions:
        mask &= catalog[RESTRICTION_FLAGS[key]]
    if min_protein > 0:
        mask &= catalog["protein_g"] >= min_protein
    if excluded:
        mask &= ~catalog["recipe_id"].isin(excluded)
    return catalog[mask]


SCALED_COLUMNS = ["kcal", "protein_g", "carbs_g", "fat_g", "sugar_g", "satfat_g", "sodium_mg"]


def with_servings(frame: pd.DataFrame, kcal_target: float, most: int = 3) -> pd.DataFrame:
    """Portions of 1-`most` servings, whichever lands closest to the target;
    calories and macros scale with the servings. Three servings only for light
    dishes (< 250 kcal and <= 45% of energy from fat, e.g. poha, upma); heavier
    ones stop at two (three mushroom omelettes were 767 kcal and 59 g fat)."""
    if frame.empty:
        return frame.assign(servings=np.ones(0, dtype=int))
    light = (frame["kcal"].to_numpy(dtype=float) < 250) & (np.nan_to_num(fat_share(frame), nan=1.0) <= 0.45)
    cap = np.where(light, most, min(most, 2))
    n = np.clip(np.rint(kcal_target / frame["kcal"].clip(lower=1).to_numpy()), 1, cap).astype(int)
    out = frame.copy()
    for col in SCALED_COLUMNS:
        if col in out:
            out[col] = out[col].to_numpy(dtype=float) * n
    out["servings"] = n
    return out


def fat_share(frame: pd.DataFrame) -> np.ndarray:
    """Share of energy from fat (9 kcal/g) over protein + carbs + fat; NaN if unknown."""
    if "fat_g" not in frame or "carbs_g" not in frame:
        return np.full(len(frame), np.nan)
    fat = frame["fat_g"].to_numpy(dtype=float) * 9
    total = frame["protein_g"].to_numpy(dtype=float) * 4 + frame["carbs_g"].to_numpy(dtype=float) * 4 + fat
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(total > 0, fat / total, np.nan)


def balanced(frame: pd.DataFrame) -> np.ndarray:
    return np.nan_to_num(fat_share(frame), nan=1.0) <= FAT_SHARE_MAX


def india_accessible(frame: pd.DataFrame, flags: pd.DataFrame) -> np.ndarray:
    """True for recipes whose ingredients are all easy to buy in India."""
    return flags["accessible"].reindex(frame["recipe_id"].to_numpy(), fill_value=False).to_numpy(dtype=bool)


def _num(value) -> float | None:
    try:
        v = float(value)
    except (TypeError, ValueError):
        return None
    return None if np.isnan(v) else round(v, 1)


@router.post("/recommend", response_model=RecommendResponse)
def recommend(
    req: RecommendRequest,
    _: None = Depends(require_bearer),
    reg: ModelRegistry = Depends(get_registry),
) -> RecommendResponse:
    restrictions, unsupported = canonical_restrictions(req.dietary_restrictions)

    if reg.recommender is None:
        log.warning("meal catalog unavailable (%s) — returning no recipes",
                    reg.errors.get("recommender", "not loaded"))
        return RecommendResponse(applied_restrictions=restrictions, unsupported_restrictions=unsupported,
                                 reason="meal catalog not loaded", model_version="fallback-empty", stub=True)

    bundle = reg.recommender
    version = bundle.get("model_version", "meal-popularity-v1")
    method = bundle.get("method", "popularity_last_365d")

    if unsupported:
        return RecommendResponse(
            applied_restrictions=restrictions,
            unsupported_restrictions=unsupported,
            reason=f"cannot verify recipes against: {', '.join(unsupported)}",
            method=method,
            model_version=version,
        )

    catalog: pd.DataFrame = bundle["catalog"]  # already sorted by popularity
    used: set[int] = set(req.exclude_recipe_ids) | set(req.liked_recipe_ids)
    meals: list[MealRecommendation] = []

    hybrid, scores = reg.meal_hybrid, None
    if hybrid is not None:
        scores = hybrid_score(hybrid, req.liked_recipe_ids)
        if not scores.cold_start:
            method, version = "hybrid_popularity_als_content", f"{version}+{hybrid.get('model_version', 'hybrid')}"

    def ranked(frame: pd.DataFrame) -> pd.DataFrame:
        """Hybrid order when there is history; popularity order otherwise."""
        if scores is None or scores.cold_start or frame.empty:
            return frame
        ids = frame["recipe_id"].to_numpy()
        pos = np.clip(np.searchsorted(hybrid["ids"], ids), 0, len(hybrid["ids"]) - 1)
        value = np.where(hybrid["ids"][pos] == ids, scores.blended[pos], -1.0)
        return frame.assign(_hybrid=value).sort_values("_hybrid", ascending=False, kind="stable")

    cuisine = (req.cuisine or "").strip().lower().replace("-", "_").replace(" ", "_") or None
    if cuisine in {"any", "none"}:
        cuisine = None

    def preferred(frame: pd.DataFrame) -> pd.DataFrame:
        """Tiers, each in hybrid order: preferred cuisine first, then (with
        macro_balance) recipes with a fat share of energy <= FAT_SHARE_MAX."""
        ordered = ranked(frame)
        if ordered.empty:
            return ordered
        tier = np.zeros(len(ordered), dtype=int)
        if cuisine in INDIAN_CUISINES and "cuisine" in ordered:
            # Indian dishes from accessible ingredients, then any accessible
            # recipe, then Indian dishes that need one hard-to-find item, then
            # everything else (only reached when the band is nearly empty).
            indian = ordered["cuisine"].to_numpy() == "indian"
            accessible = india_accessible(ordered, flags)
            # Within Indian dishes, ones named after a dish people know (dal,
            # chole, biryani, bhindi masala) before "Honey Curried Chicken".
            known = flags["known"].reindex(ordered["recipe_id"].to_numpy(), fill_value=False).to_numpy(dtype=bool)
            tier += np.select([indian & accessible & known, indian & accessible, accessible, indian], [0, 2, 4, 6], default=8)
        elif cuisine is not None and "cuisine" in ordered:
            tier += np.where(ordered["cuisine"].to_numpy() == cuisine, 0, 2)
        if req.macro_balance:
            tier += np.where(balanced(ordered), 0, 1)
        if not tier.any():
            return ordered
        return ordered.iloc[np.argsort(tier, kind="stable")]

    indian_pref = cuisine in INDIAN_CUISINES
    flags = india_flags(catalog) if indian_pref else None
    for meal in req.meals:
        pool = candidates_for(catalog, meal.slot, restrictions, meal.min_protein_g, used)
        if indian_pref and meal.slot == "breakfast" and "cuisine" in catalog:
            extra = candidates_for_any_course(catalog, restrictions, meal.min_protein_g, used)
            names = extra["name"].astype(str)
            # "filling for dosa pancake" is a component, not a breakfast.
            extra = extra[(extra["cuisine"] == "indian") & names.str.contains(INDIAN_BREAKFAST)
                          & ~names.str.contains(r"\b(?:filling|stuffing|batter|dough|chutney|sauce)\b", regex=True)]
            # An Indian breakfast is ~250-350 kcal a serving: two or three
            # servings (two dosas, a large plate of poha) meet the band.
            extra = with_servings(extra, meal.kcal_target)
            pool = pd.concat([pool[~pool["recipe_id"].isin(extra["recipe_id"])], extra])
            pool["servings"] = pool["servings"].fillna(1).astype(int)
            rank = pd.Series(np.arange(len(catalog)), index=catalog["recipe_id"].to_numpy())
            pool = pool.iloc[np.argsort(rank.reindex(pool["recipe_id"].to_numpy()).to_numpy(), kind="stable")]
        if indian_pref:
            pool = pool[~india_excluded(pool, flags)]
        widened = False
        low, high = meal.kcal_target * (1 - KCAL_BAND), meal.kcal_target * (1 + KCAL_BAND)
        picks = preferred(pool[pool["kcal"].between(low, high)]).head(req.per_meal)
        if len(picks) < req.per_meal:
            widened = True
            low = meal.kcal_target * (1 - KCAL_BAND_WIDENED)
            high = meal.kcal_target * (1 + KCAL_BAND_WIDENED)
            picks = preferred(pool[pool["kcal"].between(low, high)]).head(req.per_meal)

        used.update(int(r) for r in picks["recipe_id"])
        meals.append(
            MealRecommendation(
                slot=meal.slot,
                kcal_min=round(low, 1),
                kcal_max=round(high, 1),
                widened=widened,
                recipes=[
                    RecommendedRecipe(
                        recipe_id=int(r.recipe_id),
                        name=str(r.name),
                        kcal=round(float(r.kcal), 1),
                        protein_g=round(float(r.protein_g), 1),
                        minutes=int(r.minutes),
                        likes_last_year=int(r.likes_last_year),
                        likes_all_time=int(r.likes_all_time),
                        carbs_g=_num(getattr(r, "carbs_g", None)),
                        fat_g=_num(getattr(r, "fat_g", None)),
                        sugar_g=_num(getattr(r, "sugar_g", None)),
                        sodium_mg=_num(getattr(r, "sodium_mg", None)),
                        ingredients=list(getattr(r, "ingredients", None) or []),
                        cuisine=getattr(r, "cuisine", None) if isinstance(getattr(r, "cuisine", None), str) else None,
                        score_breakdown=explain(hybrid, scores, int(r.recipe_id)) if scores else {},
                        servings=int(getattr(r, "servings", 1)),
                    )
                    for r in picks.itertuples()
                ],
            )
        )

    return RecommendResponse(
        meals=meals,
        applied_restrictions=restrictions,
        method=method,
        model_version=version,
        history_used=scores.history_used if scores else [],
        cold_start=scores.cold_start if scores else True,
    )
