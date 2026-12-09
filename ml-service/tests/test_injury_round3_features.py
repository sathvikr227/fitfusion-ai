"""Model 3 round 3: the training baseline and the serving baseline are the same features.

Builds one synthetic athlete with a row for every day, derives its features the way
training does (`add_baseline` over week-file-style rows) and the way the endpoint does
(`week_rel_from_days` over the raw days), and requires them to match.
"""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from app.injury_load import (
    BASELINE_MIN_VALUES,
    BASELINE_WINDOW_DAYS,
    REL_FEATURES,
    WEEK_REL_FEATURES,
    WEEK_WINDOW_DAYS,
    BaggedXGB,
    derive_week_features,
    relative_features,
    week_rel_from_days,
    weeks_from_days,
)
from training.train_injury_load_round3 import add_baseline


def synthetic_days(n: int, seed: int = 0) -> list[dict]:
    rng = np.random.default_rng(seed)
    days = []
    for i in range(n):
        ran = rng.random() < 0.6
        days.append({
            "sessions": float(rng.integers(1, 3)) if ran or rng.random() < 0.3 else 0.0,
            "total_km": float(rng.uniform(4, 18)) * (1.5 if i > n - 10 else 1.0) if ran else 0.0,
            "alt_hours": float(rng.uniform(0, 1)) if rng.random() < 0.2 else 0.0,
            "strength": 1.0 if rng.random() < 0.25 else 0.0,
        })
    for d in days:  # keep the mapping consistent: any activity is a session
        if d["sessions"] == 0 and (d["total_km"] or d["alt_hours"] or d["strength"]):
            d["sessions"] = 1.0
    return days


def training_rows(days: list[dict]) -> pd.DataFrame:
    """One week-file-style row per event day t (features = the 21 days before t)."""
    rows = []
    for t in range(WEEK_WINDOW_DAYS, len(days) + 1):
        row = weeks_from_days(days[t - WEEK_WINDOW_DAYS:t])
        row.update({"athlete": 1, "injury": 0, "day": t})
        rows.append(row)
    return pd.DataFrame(rows)


# 400 days: both sides use event days -365...-28 (training rows exist from day 21 on).
# 40 days: neither side has 28 baseline values, so both use the "too little history" rule.
@pytest.mark.parametrize("n_days", [400, 40])
def test_training_and_serving_baselines_match(n_days):
    days = synthetic_days(n_days)
    trained = add_baseline(training_rows(days)).iloc[-1]  # event day = len(days), i.e. "today"
    served, count = week_rel_from_days(days)
    assert count == trained["baseline_count"] or count < BASELINE_MIN_VALUES > trained["baseline_count"]
    for name in WEEK_REL_FEATURES:
        assert served[name] == pytest.approx(float(trained[name]), abs=1e-6), name


def test_long_history_is_capped_and_complete():
    days = synthetic_days(BASELINE_WINDOW_DAYS + 50)
    features, count = week_rel_from_days(days)
    assert count == 365 - 28 + 1
    assert list(features) == WEEK_REL_FEATURES
    assert all(np.isfinite(v) for v in features.values())


def test_short_history_means_no_relative_signal():
    days = synthetic_days(WEEK_WINDOW_DAYS + 10)
    features, count = week_rel_from_days(days)
    assert count < BASELINE_MIN_VALUES
    assert all(features[f] == 0.0 for f in REL_FEATURES if f.startswith("z_"))
    weeks = weeks_from_days(days[-WEEK_WINDOW_DAYS:])
    assert features["base_km"] == pytest.approx((weeks["km_w0"] + weeks["km_w1"] + weeks["km_w2"]) / 3)


def test_spike_against_own_baseline_is_positive():
    base = [{"sessions": 1.0, "total_km": 5.0, "alt_hours": 0.0, "strength": 0.0} for _ in range(380)]
    for d in base[-7:]:
        d["total_km"] = 12.0
    features, _ = week_rel_from_days(base)
    assert features["z_km_w0"] > 0
    assert features["base_km"] == pytest.approx(35.0)
    assert features["z_km_w1"] == pytest.approx(0.0)


def test_relative_features_vectorised_equals_scalar():
    weeks = weeks_from_days(synthetic_days(WEEK_WINDOW_DAYS))
    mean = {v: 3.0 for v in ("sessions", "rest_days", "km", "max_km_day", "alt_hours", "strength")}
    sd = dict.fromkeys(mean, 2.0)
    scalar = relative_features(weeks, mean, sd, 40)
    vector = relative_features({k: np.array([v, v]) for k, v in weeks.items()},
                               {k: np.array([v, v]) for k, v in mean.items()},
                               {k: np.array([v, v]) for k, v in sd.items()}, np.array([40, 40]))
    for k, v in scalar.items():
        assert vector[k][0] == pytest.approx(v)
    assert derive_week_features(weeks)  # untouched round-2 path still works


def test_bagged_xgb_predicts_probabilities():
    rng = np.random.default_rng(0)
    X = rng.normal(size=(600, 4))
    y = (X[:, 0] + rng.normal(scale=0.5, size=600) > 1.5).astype(int)
    p = BaggedXGB(max_depth=2, n_estimators=20, bags=3).fit(X, y).predict_proba(X)
    assert p.shape == (600, 2)
    assert np.all((p >= 0) & (p <= 1))
    assert p[y == 1, 1].mean() > p[y == 0, 1].mean()
