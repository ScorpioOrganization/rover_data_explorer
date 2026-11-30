# 0014 Robust topic timing classification

Status: Accepted 2026-11-30

## Context

Sessions up to format v3 do not store QoS or filter periods, so ingest classifies each topic as
periodic or "on change" from its own data. The first rule used the coefficient of variation (CV) of
the intervals. A periodic topic with one long outage (for example 1 Hz with one 120 s gap) has a
large CV, was classified "on change", and its hold became the whole session: gaps vanished from
the timeline and conditions kept holding through the outage.

## Decision

The CV is computed after dropping intervals longer than `timing.outlier_factor` (default 10.0, must
be above 1) times the median interval. Besides that, semantics rules per entry name set the class
where it is known (`robot_pose` is periodic, latched states are on change). The class, interval and
hold stay visible in the topic's notes.

## Alternatives

- Rules only: exact for known entries, but a new topic with an outage is misclassified until
  someone adds a rule, which breaks the goal of showing unknown topics correctly. Not chosen.

## Consequences

- One more configuration key, `timing.outlier_factor`, commented in `docker/rde.toml` and
  documented in `docs/configuration.md`.
- A test keeps the case: 1 Hz for 600 s with one 120 s gap stays periodic with a hold of 2.5 s.
- Format v4 (manifest with QoS and filter period) still makes the class exact later.
