"""Model 3 round 3 — three weeks of load relative to the athlete's own baseline.

Implements demos/model3_injury/PROTOCOL_ROUND3.md (written before any round-3 feature
was compared with the label):

  * data = the week-approach file, as round 2;
  * features = WEEK (round 2) + REL (the athlete's baseline over event days d-365...d-28,
    computed here and finished by app.injury_load.relative_features, as at serving);
  * leakage screens: no single feature may reach ROC-AUC 0.75; baseline/no-baseline
    injury rates and the AUC on rows with a baseline are reported;
  * 11 candidate configurations, chosen by nested athlete-grouped CV;
  * outer 5-fold athlete-grouped CV repeated with seeds 42..46;
  * replaces round 2 iff CI low of AUC > 0.55 AND CI low of (candidate - round 2 as served) > 0.

    .venv/Scripts/python.exe -m training.train_injury_load_round3           # ~30-60 minutes
    .venv/Scripts/python.exe -m training.train_injury_load_round3 --smoke   # pipeline check, shuffled labels

Writes models/injury_load_round3.pkl, models/reports/injury_load_round3.json and figures.
The smoke run writes nothing and shuffles the labels, so it reveals no result.
"""

from __future__ import annotations

import argparse
import json
import time

import joblib
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402
from sklearn.linear_model import LogisticRegression  # noqa: E402
from sklearn.metrics import average_precision_score, brier_score_loss, roc_auc_score, roc_curve  # noqa: E402
from sklearn.model_selection import StratifiedGroupKFold  # noqa: E402
from sklearn.pipeline import make_pipeline  # noqa: E402
from sklearn.preprocessing import StandardScaler  # noqa: E402

from app.injury_load import (  # noqa: E402
    BASELINE_LAG_DAYS,
    BASELINE_MIN_VALUES,
    BASELINE_SPAN_DAYS,
    REL_FEATURES,
    WEEK0_FEATURES,
    WEEK_FEATURES,
    WEEK_REL_FEATURES,
    WEEK_VARIABLES,
    WEEKS,
    BaggedXGB,
    platt,
    relative_features,
)
from training.common import MODEL_DIR, RANDOM_SEED, REPORT_DIR, banner, ensure_dirs, write_report  # noqa: E402
from training.data_runners import WEEK_CSV_SHA256, funnel, load_runner_weeks  # noqa: E402
from training.train_injury_load import cluster_indices, fit_platt  # noqa: E402
from training.train_injury_load_round2 import (  # noqa: E402
    calibration_line,
    ci,
    deciles,
    lift,
    make_lr,
    make_xgb,
    week0_logreg,
)

ARTIFACT = "injury_load_round3.pkl"
MODEL_VERSION = "injury-load-r3-v1"
OUTER_SEEDS = [42, 43, 44, 45, 46]
BOOTSTRAP_RESAMPLES = 2000
SERVE_AUC_LOWER_BOUND = 0.55
ELEVATED_PERCENTILE = 90
LEAKAGE_AUC = 0.75
FEATURES = WEEK_REL_FEATURES
ROUND2_SERVED = {"max_depth": 2, "n_estimators": 100}  # models/injury_load_round2.pkl

# Order = tie-break preference (earlier wins a tie to 4 decimals).
CONFIGS: list[dict] = (
    [{"family": "LR", "C": c} for c in (0.01, 0.1, 1.0)]
    + [{"family": "XGB", "max_depth": d, "n_estimators": n} for d in (1, 2, 3) for n in (100, 300)]
    + [{"family": "BAG", "max_depth": d, "n_estimators": 100} for d in (2, 3)]
)
DISCLAIMER = (
    "Informational injury-risk indicator from your last 3 weeks of training load compared "
    "with your own usual load, learned from 74 competitive runners. Body regions are flagged "
    "by fixed rules, not predicted. Not a medical diagnosis."
)


def config_name(c: dict) -> str:
    if c["family"] == "LR":
        return f"LR-C{c['C']}"
    return f"{c['family']}-d{c['max_depth']}-n{c['n_estimators']}"


# ── features ──────────────────────────────────────────────────────────────────
def add_baseline(data: pd.DataFrame) -> pd.DataFrame:
    """Baseline mean/SD/count of each v_w0 over the athlete's event days d-365 ... d-28,
    then the REL features via app.injury_load.relative_features (the serving code)."""
    data = data.sort_values(["athlete", "day"]).reset_index(drop=True)
    stats = {f"{k}_{v}": np.zeros(len(data)) for v in WEEK_VARIABLES for k in ("mean", "sd")}
    count = np.zeros(len(data))
    for _, idx in data.groupby("athlete").indices.items():
        days = data["day"].to_numpy()[idx]
        lo = np.searchsorted(days, days - BASELINE_SPAN_DAYS, side="left")
        hi = np.searchsorted(days, days - BASELINE_LAG_DAYS, side="right")
        n = hi - lo
        count[idx] = n
        for v in WEEK_VARIABLES:
            x = data[f"{v}_w0"].to_numpy(dtype=float)[idx]
            c1 = np.concatenate([[0.0], np.cumsum(x)])
            c2 = np.concatenate([[0.0], np.cumsum(x * x)])
            with np.errstate(invalid="ignore", divide="ignore"):
                m = (c1[hi] - c1[lo]) / n
                var = (c2[hi] - c2[lo]) / n - m * m
            stats[f"mean_{v}"][idx] = np.where(n > 0, m, 0.0)
            stats[f"sd_{v}"][idx] = np.sqrt(np.clip(np.where(n > 0, var, 0.0), 0.0, None))
    rel = relative_features(
        {f"{v}_w{w}": data[f"{v}_w{w}"].to_numpy() for v in WEEK_VARIABLES for w in range(WEEKS)},
        {v: stats[f"mean_{v}"] for v in WEEK_VARIABLES},
        {v: stats[f"sd_{v}"] for v in WEEK_VARIABLES},
        count,
    )
    for name in REL_FEATURES:
        data[name] = rel[name]
    data["baseline_count"] = count
    data["has_baseline"] = count >= BASELINE_MIN_VALUES
    return data


# ── models ────────────────────────────────────────────────────────────────────
def make_model(c: dict, y: np.ndarray):
    if c["family"] == "LR":
        return make_lr(c["C"])
    if c["family"] == "XGB":
        return make_xgb(c["max_depth"], c["n_estimators"], y)
    return BaggedXGB(max_depth=c["max_depth"], n_estimators=c["n_estimators"], seed=RANDOM_SEED)


def fit_predict_all(X: np.ndarray, y: np.ndarray, tr: np.ndarray, te: np.ndarray) -> dict[str, np.ndarray]:
    """Raw scores on `te` for every configuration, trained on `tr` (XGBoost: one booster per
    depth, the 100-tree model read from the 300-tree one)."""
    scores: dict[str, np.ndarray] = {}
    for c in CONFIGS:
        if c["family"] in ("LR", "BAG"):
            scores[config_name(c)] = make_model(c, y[tr]).fit(X[tr], y[tr]).predict_proba(X[te])[:, 1]
    for depth in (1, 2, 3):
        model = make_xgb(depth, 300, y[tr]).fit(X[tr], y[tr])
        for trees in (100, 300):
            scores[f"XGB-d{depth}-n{trees}"] = model.predict_proba(X[te], iteration_range=(0, trees))[:, 1]
    return scores


def nested_select(X: np.ndarray, y: np.ndarray, groups: np.ndarray, train_idx: np.ndarray) -> dict:
    inner = StratifiedGroupKFold(n_splits=5, shuffle=True, random_state=RANDOM_SEED)
    oof = {config_name(c): np.zeros(len(train_idx)) for c in CONFIGS}
    for itr, iva in inner.split(train_idx, y[train_idx], groups[train_idx]):
        for name, s in fit_predict_all(X, y, train_idx[itr], train_idx[iva]).items():
            oof[name][iva] = s
    y_tr = y[train_idx]
    aucs = {name: round(float(roc_auc_score(y_tr, s)), 4) for name, s in oof.items()}
    order = [config_name(c) for c in CONFIGS]
    best = max(order, key=lambda n: (aucs[n], -order.index(n)))
    a, b = fit_platt(y_tr, oof[best])
    calibrated = platt(oof[best], a, b)
    return {"winner": best, "config": CONFIGS[order.index(best)], "inner_aucs": aucs, "platt": (a, b),
            "threshold": float(np.percentile(calibrated, ELEVATED_PERCENTILE))}


def round2_served(Xw: np.ndarray, y: np.ndarray, tr: np.ndarray, te: np.ndarray) -> np.ndarray:
    return make_xgb(ROUND2_SERVED["max_depth"], ROUND2_SERVED["n_estimators"], y[tr]).fit(Xw[tr], y[tr]) \
        .predict_proba(Xw[te])[:, 1]


def leakage_screen(frame: pd.DataFrame, y: np.ndarray) -> dict:
    out = {name: round(float(roc_auc_score(y, frame[name].to_numpy())), 4) for name in FEATURES}
    worst = max(out, key=lambda n: abs(out[n] - 0.5))
    have = frame["has_baseline"].to_numpy()
    return {"univariate_auc": out, "most_separating": worst, "max_separation": round(max(out[worst], 1 - out[worst]), 4),
            "rows_with_baseline": int(have.sum()), "rows_without_baseline": int((~have).sum()),
            "injury_rate_with_baseline": round(float(y[have].mean()), 5),
            "injury_rate_without_baseline": round(float(y[~have].mean()), 5)}


def explain(c: dict, model, X: np.ndarray) -> dict:
    if c["family"] == "LR":
        coef = model[-1].coef_[0]
        order = np.argsort(np.abs(coef))[::-1]
        return {"kind": "standardised logistic coefficients (log-odds per SD)",
                "values": {FEATURES[i]: round(float(coef[i]), 4) for i in order}}
    import xgboost

    boosters = [model] if c["family"] == "XGB" else model.models_
    dm = xgboost.DMatrix(X, feature_names=FEATURES)
    mean_abs = np.mean([np.abs(m.get_booster().predict(dm, pred_contribs=True)[:, :-1]).mean(axis=0)
                        for m in boosters], axis=0)
    order = np.argsort(mean_abs)[::-1]
    return {"kind": "mean |SHAP| (log-odds)" + (", averaged over bags" if c["family"] == "BAG" else ""),
            "values": {FEATURES[i]: round(float(mean_abs[i]), 5) for i in order}}


# ── main ──────────────────────────────────────────────────────────────────────
def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--smoke", action="store_true", help="12 athletes, shuffled labels, 1 seed, writes nothing")
    args = parser.parse_args()
    started = time.time()
    banner("Model 3 round 3 — load relative to the athlete's own baseline (PROTOCOL_ROUND3.md)")
    ensure_dirs()
    data = add_baseline(load_runner_weeks())
    data_funnel = funnel(data)
    seeds, resamples = OUTER_SEEDS, BOOTSTRAP_RESAMPLES
    if args.smoke:
        keep = np.sort(data["athlete"].unique())[:12]
        data = data[data["athlete"].isin(keep)].reset_index(drop=True)
        data["injury"] = np.random.default_rng(0).permutation(data["injury"].to_numpy())
        seeds, resamples = OUTER_SEEDS[:1], 50
        print("[smoke] 12 athletes, labels SHUFFLED — numbers below mean nothing")
    print(f"[data] {data_funnel}")

    y = data["injury"].to_numpy()
    groups = data["athlete"].to_numpy()
    X = data[FEATURES].to_numpy(dtype=float)
    Xw = data[WEEK_FEATURES].to_numpy(dtype=float)
    X0 = data[WEEK0_FEATURES].to_numpy(dtype=float)
    have = data["has_baseline"].to_numpy()
    rules = {"Rule-ACWR-km": data["acwr_km"].to_numpy(), "Rule-sessions-w0": data["sessions_w0"].to_numpy()}

    banner("Leakage screen")
    screen = leakage_screen(data, y)
    for name, auc in sorted(screen["univariate_auc"].items(), key=lambda kv: -abs(kv[1] - 0.5))[:10]:
        print(f"  {name:20s} {auc:.4f}")
    print(f"  baseline: {screen['rows_with_baseline']} rows with (injury rate {screen['injury_rate_with_baseline']}), "
          f"{screen['rows_without_baseline']} without ({screen['injury_rate_without_baseline']})")
    if screen["max_separation"] >= LEAKAGE_AUC and not args.smoke:
        raise SystemExit(f"leakage screen failed: {screen['most_separating']} separates at "
                         f"{screen['max_separation']} (>= {LEAKAGE_AUC}); investigate before training")

    # ── primary ────────────────────────────────────────────────────────────────
    names = ["Candidate", "Round2-served", "Week0-LogReg"]
    per_repeat = {n: [] for n in names}
    per_repeat_auc = {n: [] for n in names}
    flags_by_repeat, winners = [], []
    for seed in seeds:
        outer = StratifiedGroupKFold(n_splits=5, shuffle=True, random_state=seed)
        preds = {n: np.zeros(len(y)) for n in names}
        flags = np.zeros(len(y), dtype=bool)
        for fold, (tr, te) in enumerate(outer.split(X, y, groups)):
            sel = nested_select(X, y, groups, tr)
            raw = make_model(sel["config"], y[tr]).fit(X[tr], y[tr]).predict_proba(X[te])[:, 1]
            preds["Candidate"][te] = platt(raw, *sel["platt"])
            flags[te] = preds["Candidate"][te] >= sel["threshold"]
            preds["Round2-served"][te] = round2_served(Xw, y, tr, te)
            preds["Week0-LogReg"][te] = week0_logreg(X0, y, tr, te)
            winners.append({"seed": seed, "fold": fold, "winner": sel["winner"],
                            "inner_auc": sel["inner_aucs"][sel["winner"]],
                            "outer_auc": round(float(roc_auc_score(y[te], preds["Candidate"][te])), 4)})
            print(f"  seed {seed} fold {fold}: winner {sel['winner']:12s} inner {winners[-1]['inner_auc']:.4f} "
                  f"outer {winners[-1]['outer_auc']:.4f}  ({time.time() - started:.0f}s)", flush=True)
        for n in names:
            per_repeat[n].append(preds[n])
            per_repeat_auc[n].append(round(float(roc_auc_score(y, preds[n])), 4))
        flags_by_repeat.append(flags)
        print(f"  seed {seed} pooled AUC: " + ", ".join(f"{n} {per_repeat_auc[n][-1]:.4f}" for n in names), flush=True)

    mean_scores = {n: np.mean(per_repeat[n], axis=0) for n in names}
    mean_scores.update(rules)
    flags_major = np.mean(flags_by_repeat, axis=0) >= 0.5

    banner(f"Athlete-cluster bootstrap ({resamples:,} resamples)")
    samples = cluster_indices(groups, np.random.default_rng(RANDOM_SEED), resamples)
    boot = {n: [] for n in mean_scores}
    comparators = ("Round2-served", "Week0-LogReg", "Rule-sessions-w0", "Rule-ACWR-km")
    diffs = {f"Candidate minus {n}": [] for n in comparators}
    with_baseline = {"Candidate": [], "Round2-served": [], "diff": []}
    lifts = []
    for idx in samples:
        yy = y[idx]
        if yy.min() == yy.max():
            continue
        aucs = {n: roc_auc_score(yy, s[idx]) for n, s in mean_scores.items()}
        for n, v in aucs.items():
            boot[n].append(v)
        for n in comparators:
            diffs[f"Candidate minus {n}"].append(aucs["Candidate"] - aucs[n])
        hb = idx[have[idx]]
        if y[hb].min() != y[hb].max():
            a_c = roc_auc_score(y[hb], mean_scores["Candidate"][hb])
            a_r = roc_auc_score(y[hb], mean_scores["Round2-served"][hb])
            with_baseline["Candidate"].append(a_c)
            with_baseline["Round2-served"].append(a_r)
            with_baseline["diff"].append(a_c - a_r)
        lv = lift(yy, flags_major[idx])
        if np.isfinite(lv):
            lifts.append(lv)

    primary = {}
    for n, s in mean_scores.items():
        primary[n] = {"roc_auc": round(float(roc_auc_score(y, s)), 4), "roc_auc_ci95": ci(boot[n]),
                      "pr_auc": round(float(average_precision_score(y, s)), 4)}
        if n in per_repeat_auc:
            primary[n]["per_repeat_pooled_auc"] = per_repeat_auc[n]
    p_cand = mean_scores["Candidate"]
    primary["Candidate"]["brier"] = round(float(brier_score_loss(y, p_cand)), 5)
    primary["Candidate"]["brier_prevalence_only"] = round(float(brier_score_loss(y, np.full(len(y), y.mean()))), 5)
    primary["Candidate"]["calibration"] = calibration_line(y, p_cand)
    primary["Candidate"]["elevated"] = {
        "flag_rate": round(float(flags_major.mean()), 4),
        "injury_rate_flagged": round(float(y[flags_major].mean()), 5) if flags_major.any() else None,
        "injury_rate_not_flagged": round(float(y[~flags_major].mean()), 5),
        "recall": round(float(flags_major[y == 1].mean()), 4),
        "lift": round(lift(y, flags_major), 3),
        "lift_ci95": ci(lifts) if lifts else None,
    }
    differences = {k: {"difference": round(float(np.mean(v)), 4), "ci95": ci(v)} for k, v in diffs.items()}
    restricted = {
        "rows": int(have.sum()),
        "Candidate": {"roc_auc": round(float(roc_auc_score(y[have], p_cand[have])), 4),
                      "roc_auc_ci95": ci(with_baseline["Candidate"])},
        "Round2-served": {"roc_auc": round(float(roc_auc_score(y[have], mean_scores["Round2-served"][have])), 4),
                          "roc_auc_ci95": ci(with_baseline["Round2-served"])},
        "Candidate minus Round2-served": {"difference": round(float(np.mean(with_baseline["diff"])), 4),
                                          "ci95": ci(with_baseline["diff"])},
    }
    for n, m in primary.items():
        print(f"  {n:18s} ROC-AUC {m['roc_auc']:.4f} [{m['roc_auc_ci95'][0]:.3f}, {m['roc_auc_ci95'][1]:.3f}]  "
              f"PR-AUC {m['pr_auc']:.4f}")
    for k, d in differences.items():
        print(f"  {k:34s} Δ {d['difference']:+.4f} [{d['ci95'][0]:+.4f}, {d['ci95'][1]:+.4f}]")
    print(f"  rows with a baseline only: {restricted}")
    print(f"  elevated: {primary['Candidate']['elevated']}")

    ci_low = primary["Candidate"]["roc_auc_ci95"][0]
    diff_low = differences["Candidate minus Round2-served"]["ci95"][0]
    serve = ci_low > SERVE_AUC_LOWER_BOUND and diff_low > 0
    decision = {
        "rule": f"replace round 2 iff CI low of ROC-AUC > {SERVE_AUC_LOWER_BOUND} "
                "and CI low of (candidate - round 2 as served) > 0",
        "candidate_roc_auc": primary["Candidate"]["roc_auc"],
        "candidate_roc_auc_ci_low": ci_low,
        "difference_vs_round2_ci_low": diff_low,
        "serve": bool(serve),
    }
    print(f"\n[decision] {decision}")
    if args.smoke:
        print(f"[smoke] pipeline OK in {time.time() - started:.0f}s; nothing written")
        return

    # ── secondary: round 1's split (not fresh) ─────────────────────────────────
    banner("Secondary — round 1's 14 test athletes (not fresh)")
    r1 = json.loads((REPORT_DIR / "injury_load.json").read_text(encoding="utf-8"))
    is_test = np.isin(groups, sorted(set(r1["split"]["test"]["athlete_ids"])))
    dev_idx, test_idx = np.flatnonzero(~is_test), np.flatnonzero(is_test)
    sel = nested_select(X, y, groups, dev_idx)
    p_test = platt(make_model(sel["config"], y[dev_idx]).fit(X[dev_idx], y[dev_idx]).predict_proba(X[test_idx])[:, 1],
                   *sel["platt"])
    y_test = y[test_idx]
    sec_boot = [roc_auc_score(y_test[i], p_test[i])
                for i in cluster_indices(groups[test_idx], np.random.default_rng(RANDOM_SEED), BOOTSTRAP_RESAMPLES)
                if y_test[i].min() != y_test[i].max()]
    secondary = {"winner": sel["winner"], "test_athletes": int(len(np.unique(groups[test_idx]))),
                 "test_injuries": int(y_test.sum()), "roc_auc": round(float(roc_auc_score(y_test, p_test)), 4),
                 "roc_auc_ci95": ci(sec_boot), "round2_reference": 0.597}
    print(f"  {secondary}")

    # ── final model on all 74 athletes ─────────────────────────────────────────
    banner("Final model — nested selection on all 74 athletes")
    all_idx = np.arange(len(y))
    sel = nested_select(X, y, groups, all_idx)
    final = make_model(sel["config"], y).fit(X, y)
    importance = explain(sel["config"], final, X)
    print(f"  winner {sel['winner']}; threshold (p{ELEVATED_PERCENTILE}) {sel['threshold']:.5f}; prevalence {y.mean():.5f}")
    print(f"  top features: {list(importance['values'].items())[:8]}")

    fig, axes = plt.subplots(1, 2, figsize=(12, 5))
    for n, s in mean_scores.items():
        fpr, tpr, _ = roc_curve(y, s)
        axes[0].plot(fpr, tpr, lw=2 if n == "Candidate" else 1, label=f"{n} (AUC {roc_auc_score(y, s):.3f})")
    axes[0].plot([0, 1], [0, 1], "k:", lw=1)
    axes[0].set(title="ROC — all 74 athletes, out-of-fold (5 repeats)", xlabel="False positive rate",
                ylabel="True positive rate")
    axes[0].legend(fontsize=8)
    pred_d, obs_d = deciles(y, p_cand)
    axes[1].plot(pred_d, obs_d, "o-", label="Candidate (Platt, OOF)")
    lim = max(pred_d.max(), obs_d.max()) * 1.1
    axes[1].plot([0, lim], [0, lim], "k:", lw=1, label="perfect calibration")
    axes[1].set(title="Calibration by decile", xlabel="Mean predicted probability", ylabel="Observed injury rate")
    axes[1].legend(fontsize=8)
    fig.tight_layout()
    curves = REPORT_DIR / "injury_load_round3_roc_calibration.png"
    fig.savefig(curves, dpi=130)
    plt.close(fig)

    top = list(importance["values"].items())[:15][::-1]
    fig, ax = plt.subplots(figsize=(7, 5))
    ax.barh([k for k, _ in top], [v for _, v in top], color="#0891b2")
    ax.axvline(0, color="k", lw=0.8)
    ax.set(title=f"Final model ({sel['winner']}): {importance['kind']}", xlabel="value")
    fig.tight_layout()
    imp_path = REPORT_DIR / "injury_load_round3_features.png"
    fig.savefig(imp_path, dpi=130)
    plt.close(fig)

    joblib.dump({
        "model": final, "family": sel["config"]["family"], "features": FEATURES, "feature_kind": "week3_rel",
        "window_days": 21, "platt_a": sel["platt"][0], "platt_b": sel["platt"][1], "threshold": sel["threshold"],
        "prevalence": float(y.mean()), "serve": bool(serve), "model_version": MODEL_VERSION, "config": sel["config"],
        "cv_roc_auc": primary["Candidate"]["roc_auc"], "cv_roc_auc_ci95": primary["Candidate"]["roc_auc_ci95"],
        "lift": primary["Candidate"]["elevated"]["lift"], "data_sha256": WEEK_CSV_SHA256, "disclaimer": DISCLAIMER,
    }, MODEL_DIR / ARTIFACT)
    print(f"[artifact] wrote {MODEL_DIR / ARTIFACT} (serve={serve})")

    write_report("injury_load_round3", {
        "artifact": ARTIFACT, "model_version": MODEL_VERSION,
        "protocol": "demos/model3_injury/PROTOCOL_ROUND3.md (before any round-3 result)",
        "dataset": {"doi": "10.34894/UWU9PV", "version": 2, "licence": "CC0-1.0",
                    "file": "week_approach_maskedID_timeseries.csv", "sha256": WEEK_CSV_SHA256, "funnel": data_funnel},
        "baseline": {"lag_days": BASELINE_LAG_DAYS, "span_days": BASELINE_SPAN_DAYS, "min_values": BASELINE_MIN_VALUES},
        "leakage_screen": screen, "features": FEATURES, "configs": [config_name(c) for c in CONFIGS],
        "outer_seeds": OUTER_SEEDS, "outer_fold_winners": winners, "primary": primary,
        "auc_differences": differences, "rows_with_baseline": restricted, "decision": decision,
        "secondary_round1_split": secondary,
        "final": {"winner": sel["winner"], "inner_aucs": sel["inner_aucs"],
                  "platt": {"a": sel["platt"][0], "b": sel["platt"][1]},
                  "threshold_p90": round(sel["threshold"], 6), "prevalence": round(float(y.mean()), 6),
                  "explanation": importance},
        "figures": {"curves": curves.name, "features": imp_path.name},
        "runtime_seconds": round(time.time() - started),
    })


if __name__ == "__main__":
    main()
