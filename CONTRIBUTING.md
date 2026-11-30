# Contributing

## Ground rules

- **Docker only.** Never install toolchains or packages on the host (no `cargo`, `npm`, `pip` on the
  host). Every build, test and lint command runs in the dev containers through `./dev` (for example
  `./dev cargo test`, `./dev check`); see [docs/development.md](docs/development.md).
- **The spec decides.** Behaviour is described in the
  [design](design.md) and the documents it
  links. A change of behaviour needs a new decision record in `docs/decisions/`.
- **Mockups are not the spec.** `docs/ui/mockups/` is discussion material.
- **Tests first.** Write the failing test, watch it fail, make it pass. Format adapters need fixtures
  for complete, cut and odd input (see [data-formats.md](docs/data-formats.md)).
- **Configuration** parameters always get a comment next to them and an entry in the docs.
- **Prose** in docs and UI uses plain characters (no long dashes).

## Workflow

   whose dependencies are done.
3. Follow the task's steps; keep commits small; run the task's verification command.
4. Open a pull request against `main` with the task id in the title; CI must be green.
5. Tick the task's checkboxes in the plan in the same pull request.

Commit messages: imperative subject line up to 72 characters, body explaining why when it is not
obvious.

## Repository layout

See [architecture.md](docs/architecture.md#repository-layout).

## Adding a recorder format version

1. Describe the change in [data-formats.md](docs/data-formats.md) (new version row, detection rule).
2. Add fixtures under `fixtures/` (complete, cut, odd values) with the generator.
3. Add a `RecordFormat` (or `Source` / `StreamDecoder`) implementation in `backend/crates/rde-formats`
   and register it. Do not change existing adapters unless they misread old data.
4. Run the format test suite; existing fixtures must still pass.

## Adding a view type

1. Create `frontend/src/views/<kind>/` with defaults, inspector sections, renderer, exporters and
   help text, implementing `ViewType` (see [architecture.md](docs/architecture.md#view-plugins)).
2. Add the kind to the `ViewSpec` enum in `rde-model` (TypeScript types are generated) and the query
   compiler in `rde-query` if it needs new query shapes.
3. Register the view; add it to "Show me" rules and, if useful, to the wizard.
4. Tests: spec to query compilation (backend), rendering with fixture data (frontend).

## Adding type knowledge (units, enums, roles)

- New message types: run the schema sync script (M1) to copy `.msg` files from the rover software into
  `schemas/msgs/`.
- Units, labels, roles and derived fields: edit `schemas/semantics/*.yaml` (each entry commented).
