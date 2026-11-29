# 0008 Condition filters are the first power user feature

Status: Accepted 2026-11-29

## Context

Power users want complex analyses. Candidates: condition filters, derived fields, a SQL console,
Python and CLI access.

## Decision

The first usable version has condition filters: `field op value` (optionally "for at least N s")
turned into time intervals that highlight, keep only or exclude data in every view. Derived fields,
SQL console, Python and CLI access come in later milestones.

## Consequences

- The query layer needs interval evaluation with sample and hold semantics from the start.
- The later features reuse the same DuckDB views and FieldRef syntax.
