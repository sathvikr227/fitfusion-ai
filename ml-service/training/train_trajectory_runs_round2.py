"""Model 4 round 2 — the Transformer reads 12 runs (8 context + 4 input).

Implements demos/model4_trajectory/PROTOCOL_ROUND2.md (committed 9e6131f before training):
same windows, athlete split and labels as round 1, restricted to windows with a recent
previous window; trained 12 epochs (seed 42, best validation macro-F1); test once against
the round-1 artifact on the same windows; serve iff CI low of the paired accuracy gain > 0.

    .venv/Scripts/python.exe -u -m training.train_trajectory_runs_round2

Writes models/trajectory_runs_round2.pt + trajectory_runs_round2_meta.json and
models/reports/trajectory_runs_round2.json.
"""

from __future__ import annotations

import json
import os
import time

import numpy as np
import torch
import torch.nn as nn
from sklearn.ensemble import HistGradientBoostingClassifier

from app.trajectory_runs import CLASSES, CONTEXT_MAX_DAYS, CONTEXT_SEQ_LEN, SESSION_FEATURES, RunTransformer, predict_probs
from training.common import MODEL_DIR, RANDOM_SEED, REPORT_DIR, banner, ensure_dirs, write_report
from training.data_strava import FILES, build_context_windows, build_windows, label, load_runs, verify
from training.train_trajectory_runs import bootstrap, split_athletes, summary

ARTIFACT = "trajectory_runs_round2.pt"
META = "trajectory_runs_round2_meta.json"
MODEL_VERSION = "trajectory-runs-transformer-r2-ctx12"
EPOCHS, BATCH, LR = 12, 512, 1e-3
# TRAJ_SMOKE=1: 20k training windows, 1 epoch, validation athletes stand in for test, writes nothing.
SMOKE = os.environ.get("TRAJ_SMOKE") == "1"


def train(data: dict) -> tuple[RunTransformer, list[dict]]:
    torch.manual_seed(RANDOM_SEED)
    np.random.seed(RANDOM_SEED)
    model = RunTransformer(seq_len=CONTEXT_SEQ_LEN)
    optimiser = torch.optim.Adam(model.parameters(), lr=LR)
    loss_fn = nn.CrossEntropyLoss()
    xtr, ytr, xva = torch.from_numpy(data["xtr"]), torch.from_numpy(data["ytr"]), torch.from_numpy(data["xva"])
    gen = torch.Generator().manual_seed(RANDOM_SEED)
    best_state, best_f1, history = None, -1.0, []
    for epoch in range(1, (1 if SMOKE else EPOCHS) + 1):
        start = time.time()
        model.train()
        order = torch.randperm(len(xtr), generator=gen)
        total = 0.0
        for i in range(0, len(order), BATCH):
            idx = order[i:i + BATCH]
            optimiser.zero_grad()
            loss = loss_fn(model(xtr[idx]), ytr[idx])
            loss.backward()
            optimiser.step()
            total += loss.item() * len(idx)
        model.eval()
        with torch.no_grad():
            pred = torch.cat([model(xva[i:i + 8192]).argmax(1) for i in range(0, len(xva), 8192)]).numpy()
        val = summary(data["yva"], pred)
        history.append({"epoch": epoch, "train_loss": round(total / len(xtr), 4),
                        "val_accuracy": val["accuracy"], "val_macro_f1": val["macro_f1"]})
        if val["macro_f1"] > best_f1:
            best_f1, best_state = val["macro_f1"], {k: v.clone() for k, v in model.state_dict().items()}
        print(f"    epoch {epoch:2d}  loss {total / len(xtr):.4f}  val acc {val['accuracy']:.4f}  "
              f"macro-F1 {val['macro_f1']:.4f}  ({time.time() - start:.0f}s)", flush=True)
    model.load_state_dict(best_state)
    model.eval()
    return model, history


def main() -> None:
    torch.set_num_threads(8)
    started = time.time()
    banner("Model 4 round 2 — 12-run context (PROTOCOL_ROUND2.md)")
    ensure_dirs()
    verify()
    runs, funnel = load_runs()
    w1 = build_windows(runs)                     # round 1's windows, only for its athlete split
    masks1 = split_athletes(w1["athlete"])
    split_ids = {name: np.unique(w1["athlete"][m]) for name, m in masks1.items()}
    w = build_context_windows(runs)
    del runs
    assert w["round1_windows"] == w1["windows"], "round-2 builder does not reproduce round 1's windows"
    del w1
    meta1 = json.loads((MODEL_DIR / "trajectory_runs_meta.json").read_text(encoding="utf-8"))
    q1, q2 = meta1["label_thresholds"]["q1"], meta1["label_thresholds"]["q2"]
    y = label(w["change"], q1, q2)
    masks = {name: np.isin(w["athlete"], ids) for name, ids in split_ids.items()}
    tr, va, te = masks["train"], masks["val"], masks["test"]
    if SMOKE:
        keep = np.zeros(len(tr), dtype=bool)
        keep[np.random.default_rng(0).choice(np.flatnonzero(tr), 20000, replace=False)] = True
        tr, te = keep, va
        print("[smoke] 20k training windows, 1 epoch, VALIDATION athletes as test; nothing written")
    split = {name: {"windows": int(m.sum()), "athletes": int(np.unique(w["athlete"][m]).size),
                    "class_counts": {CLASSES[c]: int((y[m] == c).sum()) for c in range(3)}}
             for name, m in masks.items()}
    print(f"[data] round-1 windows {w['round1_windows']:,}; with a previous window <= {CONTEXT_MAX_DAYS} d: "
          f"{w['windows']:,}")
    for name, s in split.items():
        print(f"[split] {name}: {s}")

    flat_dim = len(SESSION_FEATURES)
    mean = w["x12"][tr].reshape(-1, flat_dim).mean(0)
    std = w["x12"][tr].reshape(-1, flat_dim).std(0)
    norm = lambda x: ((x - mean) / np.where(std == 0, 1, std)).astype(np.float32)  # noqa: E731
    data = {"xtr": norm(w["x12"][tr]), "ytr": y[tr], "xva": norm(w["x12"][va]), "yva": y[va]}
    xte, yte = norm(w["x12"][te]), y[te]

    banner("Transformer (12 runs) — seed 42")
    model, history = train(data)
    with torch.no_grad():
        xt = torch.from_numpy(xte)
        pred_r2 = torch.cat([model(xt[i:i + 8192]).argmax(1) for i in range(0, len(xt), 8192)]).numpy()

    banner("Round 1 as served, and baselines")
    r1 = RunTransformer()
    r1.load_state_dict(torch.load(MODEL_DIR / "trajectory_runs.pt", map_location="cpu"))
    pred_r1 = np.concatenate([predict_probs(r1, meta1, w["x4"][te][i:i + 8192]).argmax(1)
                              for i in range(0, int(te.sum()), 8192)])
    gbm = HistGradientBoostingClassifier(early_stopping=True, validation_fraction=0.1, random_state=RANDOM_SEED)
    gbm.fit(data["xtr"].reshape(len(data["xtr"]), -1), data["ytr"])
    preds = {"Transformer-12 (round 2)": pred_r2, "Transformer-4 (round 1 served)": pred_r1,
             "Gradient boosting (12 runs)": gbm.predict(xte.reshape(len(xte), -1)),
             "Majority": np.full(len(yte), int(np.bincount(y[tr]).argmax()))}

    banner("Test athletes — round-2 model scored once")
    test = {name: summary(yte, p) for name, p in preds.items()}
    cis, samples = bootstrap(w["athlete"][te], yte, preds)
    for name in test:
        test[name]["ci95"] = cis[name]
        print(f"  {name:32s} acc {test[name]['accuracy']:.4f} {cis[name]['accuracy']}  "
              f"macro-F1 {test[name]['macro_f1']:.4f}")
    main_name = "Transformer-12 (round 2)"
    differences = {}
    for name in preds:
        if name == main_name:
            continue
        d = samples[main_name] - samples[name]
        differences[f"round 2 minus {name}"] = {
            "difference": round(test[main_name]["accuracy"] - test[name]["accuracy"], 4),
            "ci95": [round(float(np.percentile(d, 2.5)), 4), round(float(np.percentile(d, 97.5)), 4)]}
        print(f"  round 2 − {name:32s} {differences[f'round 2 minus {name}']}")

    gain = differences["round 2 minus Transformer-4 (round 1 served)"]
    serve = gain["ci95"][0] > 0
    decision = {"rule": "serve iff CI low of (round-2 - round-1 served) test accuracy > 0",
                "gain": gain, "serve": bool(serve),
                "slide_target_accuracy_over_0_65_met": bool(test[main_name]["accuracy"] > 0.65)}
    print(f"\n[decision] {decision}")
    if SMOKE:
        print(f"[smoke] OK in {time.time() - started:.0f}s")
        return

    torch.save(model.state_dict(), MODEL_DIR / ARTIFACT)
    (MODEL_DIR / META).write_text(json.dumps({
        "model_version": MODEL_VERSION, "serve": bool(serve), "seq_len": CONTEXT_SEQ_LEN,
        "features": SESSION_FEATURES, "feature_mean": mean.tolist(), "feature_std": std.tolist(),
        "classes": CLASSES, "label_thresholds": {"q1": q1, "q2": q2},
        "test_accuracy": test[main_name]["accuracy"], "test_accuracy_ci95": cis[main_name]["accuracy"],
    }, indent=2), encoding="utf-8")
    write_report("trajectory_runs_round2", {
        "artifact": [ARTIFACT, META], "model_version": MODEL_VERSION,
        "protocol": "demos/model4_trajectory/PROTOCOL_ROUND2.md (9e6131f, before training)",
        "dataset": {"doi": "10.6084/m9.figshare.16620238", "files_md5": FILES, "funnel": funnel,
                    "round1_windows": w["round1_windows"], "windows_with_context": w["windows"]},
        "label": {"q1": q1, "q2": q2, "source": "round 1 (trajectory_runs_meta.json)"},
        "split": split,
        "transformer": {"config": {"seq_len": CONTEXT_SEQ_LEN, "d_model": 32, "heads": 4, "layers": 2,
                                   "epochs": EPOCHS, "batch": BATCH, "lr": LR, "seed": RANDOM_SEED},
                        "history": history},
        "test": test, "accuracy_differences": differences, "decision": decision,
        "runtime_seconds": round(time.time() - started),
    })
    print(f"[artifact] wrote {ARTIFACT}, {META} (serve={serve}) in {time.time() - started:.0f}s")


if __name__ == "__main__":
    main()
