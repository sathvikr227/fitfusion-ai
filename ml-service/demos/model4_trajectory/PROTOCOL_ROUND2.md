# Model 4 — round 2 protocol (pre-registered)

Written 2026-11-20, before any round-2 model was trained. The owner asked to improve model
performance and delegated the decisions ("u decide everything … finish all models",
2026-11-20). Round 1 (`PROTOCOL.md`, `RESULTS.md`) is unchanged and keeps serving unless the
rule below says otherwise.

## What is already known

- Round 1: Transformer over the last 4 run-days, test accuracy 0.481 [0.478, 0.484] on 5,214
  held-out athletes; gradient boosting 0.464. Validation macro-F1 is ~0.47 after one epoch and
  never passes ~0.483: more epochs or a larger model are unlikely to help.
- The label compares the median pace of the next 4 runs with the median of the last 4. With only
  4 runs the model cannot tell a slow patch from the athlete's normal pace, which is the
  regression-to-the-mean signal the label rewards.
- **The test athletes are the same as round 1's** and were scored once, by the round-1 model.
  The round-2 model has not seen them, and nothing below is tuned on them.

## Change

Input = the **12 runs before the outcome**: the 8 runs immediately before the 4 input runs
(the athlete's previous training window), then the 4 input runs. Same 5 features per run
(distance, hours, Riegel 10 km pace, gap days, weekday), normalised with training-athlete
means/SDs. Same architecture (2 layers, 4 heads, d_model 32), with 12 learned positions.

## Data

Same file, cleaning, windows, athlete split (70/15/15, seed 42) and label thresholds as round 1
(tertiles of training athletes: q1 −0.0223, q2 +0.0211). **Subset:** windows whose previous
window of the same athlete is complete and starts no more than 120 days before the current
window. All numbers in round 2 are on this subset, for every model.

## Training

Seed 42, 12 epochs, batch 512, Adam lr 1e-3; the epoch with the best validation macro-F1 is
kept. (12 epochs, not 20: round 1's validation curve was flat after epoch 4, and CPU time is
limited.)

## Test (once)

On the test athletes' subset windows:
1. **Round-2 Transformer** (12 runs).
2. **Round-1 Transformer as served** (the existing artifact, applied to the last 4 runs).
3. Gradient boosting on the flattened 12 runs (sklearn HistGradientBoosting, defaults with early
   stopping, as round 1), and majority class.

Accuracy and macro-F1 with athlete-cluster bootstrap CIs (1,000 resamples), paired differences.

## Serving rule (fixed now)

Round 2 serves **iff the lower bound of the 95% CI of (round-2 − round-1 served) test accuracy
is above 0**. Then the endpoint uses round 2 when 12 runs are available and round 1 when only
4–11 are (`basis` says which), and Next.js sends the last 12 running days. Otherwise round 1
keeps serving unchanged and round 2 is reported as a negative result. The slide target
(accuracy > 0.65) is reported as met / not met.
