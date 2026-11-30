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

## Amendment 2026-11-30

Owner decision (, chosen after the M1.4 review): the cut tail rule also compares list
lengths with the previous record.

Rule: when the last record of a file would be kept by the rule above (file ends with a newline,
same leaf paths as the previous message record), every list in it (top level and nested, block and
flow lists, lists of strings and of messages, elements addressed by index) is compared by element
count with the list at the same path in the previous message record of that file. When any list is
shorter, the last record is dropped and reported as cut. Longer or equal keeps it; a path absent in
the previous record is not compared. Single record files and root string records
(`"Deserialization failed!"`) are unchanged.

Reason: a list counts as one leaf, so a cut exactly after a newline inside a trailing block list
(for example `position` of a v1 or v2 JointState) or list of messages left the leaf paths unchanged
and kept a shortened list without a warning. That is silently wrong data, against the anti goal
"never drop cut records without saying so".

Refinement (, same day):

- Only block lists (`- ` lines: lists of strings and of messages, and lists of numbers or
  booleans before v3) are compared. Flow lists (`[...]`, every list of primitives from v3 on, byte
  payloads included) are not: a cut inside one is already caught by its missing `]` and newline,
  so comparing them would only report complete records with variable length data as cut. A file
  with any flow list writes all its lists of primitives as flow lists; the parser uses that to
  tell them apart.
- On the trailing path of the last record (its last field in file order, down through messages
  and the last element of lists), the last element of every list of messages must have the same
  leaf paths as the element before it, when there is one; otherwise the record is dropped and
  reported as cut. This closes a cut between the field lines of the last element, where the
  element count is unchanged. It also applies to a single record file.

Consequences:

- A complete last record whose block list is legitimately shorter than in the previous record is
  reported as cut and dropped, like a changed set of leaf paths. Flow lists, which hold the large
  variable length payloads of v3, never cause this.
- Still not caught: a cut right after a newline inside a trailing `|` string (no length to
  compare), and a cut inside a block list of the last element of a list of messages that has more
  elements than in the previous record (the path is absent there, so nothing to compare with).
- The parser computes the list lengths only for the last record and the record it is compared
  with; no extra record stays in memory.
