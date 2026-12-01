# Quarks

This repository is Matter's own marketplace, and a list: `marketplace.json` holds its `name`, `description`, `version` and `quarks`, each a pin of a repository with `quark.json` at its root: `{ url, commit, tree, kit }`. Matter shows the quarks in the list's order. A listed repository that is a marketplace itself is refused.

- Work on a quark in its own repository, by its `AGENTS.md`; each installs, tests and builds there against the installed Matter's kit. People get the commit its pin here names, never its `main`.
- A new quark: its repository first, then its pin in `quarks` (`node scripts/pin.ts <url> main`) and a line in `README.md`. Moving and reviewing a pin: `README.md`, Pins.
- Once turned on, a merge to `main` runs the Publish workflow, which publishes the signed listing Matter reads. `npm test` checks the publish and this list; `npm run check-pins` checks every pin against its repository, as each pull request's Check does.
