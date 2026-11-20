"""Open a saved model artifact (.pkl / .pt / .zip) and print what is inside it.

A .pkl file is a binary Python pickle, so an editor cannot show it. This script
loads it exactly the way the service does (joblib / torch / stable-baselines3)
and writes a readable report: metadata, hyperparameters, feature names,
feature importances, the first XGBoost tree, table previews, layer shapes.

    .venv/Scripts/python.exe inspect_model.py models/calorie_hr_model.pkl
    .venv/Scripts/python.exe inspect_model.py --served      # the 7 artifacts the API loads

Each report is also saved to models/inspect/<file>.txt so you can open it in VS Code.
"""

from __future__ import annotations

import io
import json
import sys
from contextlib import redirect_stdout
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
OUT_DIR = HERE / "models" / "inspect"

# What app/model_registry.py loads at startup, one per model.
SERVED = [
    ("Model 1  session energy (XGBoost HR)", "models/calorie_hr_model.pkl"),
    ("Model 2  meal catalog (popularity + dietary flags)", "models/meal_catalog.pkl"),
    ("Model 2  meal hybrid (popularity + ALS + TF-IDF)", "models/meal_hybrid_serving.pkl"),
    ("Model 2  exercise recommender (content-based)", "models/exercise_index.pkl"),
    ("Model 3  injury risk round 2 (XGBoost)", "models/injury_load_round2.pkl"),
    ("Model 4  running trajectory Transformer", "models/trajectory_runs.pt"),
    ("Model 5  PPO agent", "models/rl_ppo_agent.zip"),
]

PREVIEW = 8  # list items / table rows shown


def short(value, limit: int = 120) -> str:
    text = repr(value)
    return text if len(text) <= limit else text[:limit] + " ..."


def describe_xgb(model, feature_names=None) -> None:
    booster = model.get_booster()
    params = {k: v for k, v in model.get_params().items() if v is not None}
    print(f"    type: {type(model).__name__}")
    print(f"    hyperparameters: {json.dumps(params, default=str)}")
    print(f"    trees: {booster.num_boosted_rounds()}")
    names = feature_names or booster.feature_names
    gain = booster.get_score(importance_type="gain")
    if gain:
        print("    feature importance (gain):")
        total = sum(gain.values())
        for key, score in sorted(gain.items(), key=lambda kv: -kv[1]):
            label = key
            if names and key.startswith("f") and key[1:].isdigit() and int(key[1:]) < len(names):
                label = names[int(key[1:])]
            print(f"      {label:<34} {score / total:6.1%}")
    print("    first tree (if feature < split go 'yes', leaf = output value):")
    for line in booster.get_dump(with_stats=False)[0].splitlines():
        print("      " + line)


def describe_value(key: str, value, indent: str = "  ") -> None:
    mod = type(value).__module__
    if mod.startswith("xgboost"):
        print(f"{indent}{key}: XGBoost model")
        describe_xgb(value)
    elif mod.startswith("sklearn"):
        print(f"{indent}{key}: {type(value).__name__}  {short(value.get_params() if hasattr(value, 'get_params') else value)}")
    elif type(value).__name__ == "DataFrame":
        print(f"{indent}{key}: table {value.shape[0]:,} rows x {value.shape[1]} columns")
        print(f"{indent}  columns: {list(value.columns)}")
        with_pd = value.head(PREVIEW).to_string(max_colwidth=30)
        for line in with_pd.splitlines():
            print(f"{indent}  {line}")
    elif isinstance(value, np.ndarray) or type(value).__name__ in ("csr_matrix", "csr_array"):
        print(f"{indent}{key}: array shape {value.shape}, dtype {value.dtype}")
        if isinstance(value, np.ndarray) and value.size and np.issubdtype(value.dtype, np.number):
            print(f"{indent}  min {value.min():.4g}  mean {value.mean():.4g}  max {value.max():.4g}")
            print(f"{indent}  first row(s): {np.array2string(value[:2], precision=3, threshold=20)}")
    elif isinstance(value, dict):
        print(f"{indent}{key}: dict with {len(value)} keys")
        for k, v in list(value.items())[:PREVIEW * 3]:
            if isinstance(v, (dict, list, np.ndarray)) or type(v).__name__ == "DataFrame":
                describe_value(str(k), v, indent + "  ")
            else:
                print(f"{indent}  {k}: {short(v)}")
    elif isinstance(value, (list, tuple)):
        print(f"{indent}{key}: list of {len(value)}")
        for item in value[:PREVIEW]:
            print(f"{indent}  - {short(item)}")
        if len(value) > PREVIEW:
            print(f"{indent}  ... {len(value) - PREVIEW} more")
    else:
        print(f"{indent}{key}: {short(value, 300)}")


def describe_pkl(path: Path) -> None:
    import joblib

    bundle = joblib.load(path)
    if isinstance(bundle, dict):
        features = bundle.get("feature_names") or bundle.get("features")
        print(f"A dict ('bundle') with {len(bundle)} entries: {list(bundle)}\n")
        for key, value in bundle.items():
            if type(value).__module__.startswith("xgboost"):
                print(f"  {key}: XGBoost model")
                describe_xgb(value, features)
            else:
                describe_value(key, value)
    else:
        describe_value("object", bundle)


def describe_pt(path: Path) -> None:
    import torch

    state = torch.load(path, map_location="cpu", weights_only=True)
    meta_path = path.with_name(path.stem + "_meta.json")
    if path.name == "trajectory_runs.pt":
        from app.trajectory_runs import RunTransformer

        model = RunTransformer()
        model.load_state_dict(state)
        print("Architecture:")
        print(model)
        print()
    total = sum(t.numel() for t in state.values())
    print(f"Weights: {len(state)} tensors, {total:,} parameters")
    for name, tensor in state.items():
        print(f"  {name:<60} {tuple(tensor.shape)}")
    if meta_path.exists():
        print(f"\nMetadata ({meta_path.name}):")
        print(meta_path.read_text(encoding="utf-8"))


def describe_zip(path: Path) -> None:
    from stable_baselines3 import PPO

    agent = PPO.load(str(path), device="cpu")
    print(f"Observation space: {agent.observation_space}")
    print(f"Action space: {agent.action_space}  (0 = REDUCE, 1 = MAINTAIN, 2 = INCREASE)")
    print(f"Trained for {agent.num_timesteps:,} steps, gamma {agent.gamma}, learning rate {agent.learning_rate}")
    print("\nPolicy network:")
    print(agent.policy)
    params = sum(p.numel() for p in agent.policy.parameters())
    print(f"\nParameters: {params:,}")
    meta_path = path.with_name("rl_ppo_meta.json")
    if path.name == "rl_ppo_agent.zip" and meta_path.exists():
        print(f"\nMetadata ({meta_path.name}):")
        print(meta_path.read_text(encoding="utf-8"))


def inspect(path: Path, title: str | None = None) -> str:
    buf = io.StringIO()
    with redirect_stdout(buf):
        print("=" * 78)
        print(title or path.name)
        print(f"file: {path.relative_to(HERE)}  ({path.stat().st_size / 1e6:.2f} MB)")
        print("=" * 78)
        try:
            if path.suffix == ".pkl":
                describe_pkl(path)
            elif path.suffix == ".pt":
                describe_pt(path)
            elif path.suffix == ".zip":
                describe_zip(path)
            else:
                print(f"unsupported file type {path.suffix}")
        except Exception as exc:  # noqa: BLE001
            print(f"could not load: {type(exc).__name__}: {exc}")
        print()
    report = buf.getvalue()
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    (OUT_DIR / f"{path.name}.txt").write_text(report, encoding="utf-8")
    return report


def main(argv: list[str]) -> None:
    sys.path.insert(0, str(HERE))
    sys.stdout.reconfigure(encoding="utf-8")
    if not argv or argv[0] == "--served":
        targets = [(title, HERE / p) for title, p in SERVED]
    else:
        targets = [(None, Path(a).resolve()) for a in argv]
    for title, path in targets:
        if not path.exists():
            print(f"missing: {path}")
            continue
        print(inspect(path, title))
    print(f"Reports saved in {OUT_DIR.relative_to(HERE)}/ (open the .txt files in VS Code).")


if __name__ == "__main__":
    main(sys.argv[1:])
