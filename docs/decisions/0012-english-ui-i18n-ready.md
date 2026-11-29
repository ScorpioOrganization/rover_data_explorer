# 0012 English UI, ready for translation

Status: Accepted 2026-11-29

## Context

The team speaks Polish; the code and docs are in English. Novices might prefer Polish later.
Adding translations after the fact means touching every component.

## Decision

English only in the first versions, but every UI string goes through `t()` (`react-i18next`) with
an English catalog from the first component on. A lint rule rejects literal strings in JSX.

## Consequences

- Small cost per component from the start; Polish later is a catalog plus review, not a refactor.
- Help texts and the tour live in the catalog or in per language Markdown files.
