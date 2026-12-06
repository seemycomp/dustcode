# AGENTS.md

## Scope and entry points

- Dustcode ships only the VS Code extension (`dustcode.dustcode`, workspace package `dustcode`) and its bundled `kilo` backend (`packages/opencode`, `@kilocode/cli`). Other upstream products remain in the Bun/Turbo workspace but are not shipped by this fork.
- Read [VS Code instructions](packages/kilo-vscode/AGENTS.md) or [backend instructions](packages/opencode/AGENTS.md) before editing that package. The extension builds a Node host from `src/extension.ts` and separate SolidJS webviews from `webview-ui/`, including Agent Manager. Shared extension UI lives in `packages/kilo-ui`; the backend entry point is `packages/opencode/src/index.ts`.
- The sidebar, editor chat tabs, and Agent Manager share one `KiloConnectionService` and one current `kilo serve` process per extension host. Worktree requests are scoped by `directory`; service-closure state is still shared. Keep standalone chat paths independent of Agent Manager panel initialization.
- Keep VS Code IDs under `dustcode.*`, project config and state under `.dustcode/`, and backend data isolated via `DUSTCODE_HOME`. Do not adopt upstream `.kilo/` or `.kilocode/` state. The repo's `.dustcode/kilo.jsonc` disables snapshots.

## Setup and verification

- Install from the root with the Bun version in `package.json` and `bun install --frozen-lockfile` (Windows CI adds `--linker hoisted`). Use the root `bun.lock`; catalog versions and dependency patches are defined in root `package.json`.
- Do not run an unfiltered `bun test` or `bun run test` at the root. Run package tests from the package directory so its Bun preloads are applied.
- From `packages/kilo-vscode`: `bun test tests/unit/session-lifecycle.test.ts` is a focused unit run; `bun run test:unit` is the full extension unit suite. The package preload already stubs `vscode`. `bun run typecheck` checks both host and webview; `bun run lint` runs extension ESLint (root `bun run lint` is Oxlint).
- VS Code integration tests are separate from Bun unit tests. In `packages/kilo-vscode`, run `bun run compile-tests` and `bun run compile` first, then `bun x vscode-test --grep "test name"`. The runner reads `out/test/**/*.test.js`.
- From `packages/opencode`: `bun test test/tool/tool-define.test.ts` for one file; `bun run test --concurrency 2 test/session/` for a group in isolated per-file processes. `test/preload.ts` sets temporary XDG paths, a model fixture, and an in-memory database. See [backend test fixtures](packages/opencode/test/AGENTS.md) before creating another test runtime.
- For cross-package extension/backend changes, run `bun run --cwd packages/kilo-vscode prepare:sdk` before root `bun run typecheck:vscode` and `bun run test:vscode`, as in CI. Use the focused typecheck wrapper rather than bare `turbo typecheck`; it handles Windows Bun shims and avoids unrelated products.
- After changing HTTP routes or SDK schemas, run `bun run script/generate.ts` from root to update generated SDK, OpenAPI, and CLI docs. For SDK-only regeneration use `bun run --cwd packages/sdk/js build`. Never hand-edit `packages/sdk/js/src/{gen,v2/gen}/`.

## Running and packaging

- Run `bun dev serve --port 0` from root to exercise the current checkout over HTTP, not `kilo serve` on `PATH`. See [TESTING.md](TESTING.md) for request scoping. VS Code normally uses the bundled binary, so backend source edits require a rebuild to test in the extension.
- `bun run extension:isolated` builds and launches VS Code with reusable `.kilo-dev/` state. `bun run extension:isolated:clean` wipes that profile and backend storage first. Use `--no-build` only to reuse an existing build; pass `--workspace` with an absolute path to open a different workspace.
- Root `bun run build:vscode` builds the current platform's `packages/kilo-vscode/out/dustcode-<target>.vsix`; Linux needs Zig 0.14.0. `--force` rebuilds the local backend without disabling the SDK cache. [RELEASING.md](RELEASING.md) covers local builds and CI artifacts; neither build nor CI publishes anything.

## Fork and CI guardrails

- [`.github/workflows/test-vscode.yml`](.github/workflows/test-vscode.yml) is the active build/test recipe, including extension format, Knip, and marker checks. Linux sandbox tests need a bubblewrap helper (`KILO_BWRAP_PATH`) and enabled user namespaces; see the workflow for setup. Archived `.disabled` workflows do not run; update `script/check-workflows.ts` when adding or removing a runnable workflow.
- Keep Kilo-specific backend code/tests in `packages/opencode/src/kilocode/` and `test/kilocode/` where possible. Mark unavoidable shared OpenCode edits with `kilocode_change` (inline, `start`/`end`, or `- new file`); not in Kilo-owned paths. Verify with `bun run script/check-opencode-annotations.ts --worktree`; see the [merge guide](.kilo/skills/kilocode-merge-minimizer/SKILL.md) for marker placement.
- `core`, `llm`, and `schema` must not import CLI or extension internals (`bun run check:architecture`). Do not add runtime-backed Promise facades to shared backend Effect services; use service dependencies, `AppRuntime`, or a Kilo-owned boundary. Check with `bun run script/check-opencode-promise-facades.ts`.
- `bun install` sets repo-local `merge.conflictStyle=zdiff3`; upstream merge tools rely on the embedded merge base. Do not override it.

## Local conventions

- Edit only the current worktree. For a base update, preserve edits and staging without using the shared stash stack. After a conflict-free update, verify ancestry, conflicts, and restored edits; run targeted checks only for authored resolutions or when explicitly requested.
- Default new locals, parameters, and helpers to short single-word names. Use `Promise.withResolvers<T>()` for deferred promises, `.at()` for optional indexing, and early returns rather than `else`. Do not leave empty `catch` blocks. Reserve Bun runtime APIs for code that runs under Bun, not the VS Code host.
- Markdown is excluded from Prettier; use single-space table cells, not alignment padding. Use Conventional Commit-style commit messages and PR titles, e.g. `fix(vscode): ...`.
- Record user-facing changes in one concise [changeset](.changeset/README.md) per PR, targeting `dustcode`. Describe the user-visible result; versions and release notes are maintained manually.
