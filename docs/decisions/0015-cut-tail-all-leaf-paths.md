# 0015 Cut tail check compares all leaf paths

Status: Accepted 2026-11-30

## Context

A crash or power loss can cut the last record of a file anywhere. The first rule compared the top
level fields of the last record with the previous record. A record cut inside its last nested
message has all top level fields present, so it was kept with missing values.

## Decision

Keep the last record only when the file ends with a newline and the record has the same set of leaf
paths as the previous record of that file (nested message fields included; a list counts as one
leaf, its contents are not compared). A single record file keeps its record when it ends with a
newline. From format v4 on, ingest also drops a last record that misses a leaf of its type. The
exact text is "Cut tail rule" in `interfaces.md` and quirk 5 in
[data-formats.md](../data-formats.md).

## Alternatives

- Top level fields only: simple, but keeps a record cut inside its last nested message with missing
  values, which is silently wrong data. Not chosen.

## Consequences

- A rare false "cut" is possible when a message legitimately has a different set of leaf paths
  from one record to the next; the report says "last record cut off" so the user can see it.
- The check needs the type registry only from v4 on.
