---
title: "Dustcode selective backports from Kilo v7.8.40 - Plan"
type: fix
date: 2026-11-28
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Dustcode selective backports from Kilo v7.8.40 - Plan

## Goal Capsule

Users should be able to work across two projects without a command, approval, attachment or credential being applied to the wrong target. Long chats should compact at the configured threshold and remain usable after cancellation or a truncated summary. Ship those fixes in the Dustcode VSIX, not by switching the fork to the Kilo binary.

**Handoff:** GPT 6.2 Sol implements and verifies locally. Separate independently reviewable changes; this plan does not authorize publishing, pushing, opening PRs or modifying the user's existing changes. The user owns release decisions.

---

## Product Contract

### Summary

Backport selected released behavior, not every commit since the fork. The additional defensive review of attachments, patch moves and provider credentials is in scope by user choice. Only change behavior where the Dustcode build still has a gap.

### Problem Frame

On 2026-11-28 the common baseline was `eb11204e8f` (v7.8.17); Dustcode `50fabfad06` had 32 subsequent commits plus uncommitted extension work. The reference is [Kilo v7.8.40](https://github.com/Kilo-Org/kilocode/releases/tag/v7.8.40), commit `c0b44ac0b63b4c8354db3b36ac0ed19a552ccc56`, not the later `main` (`e7ab222`). Release notes headed 7.8.36 are included in this tag. Fork-specific session placement, replay, snapshots, custom providers and cached VSIX builds make a blanket merge inappropriate.

### Requirements

| ID | Outcome |
|---|---|
| R1 | Selected dependency fixes reach the actual shipped backend/webview and build tools; the install remains reproducible. |
| R2 | Session mutations and permission/question replies use the authoritative owner; if ownership cannot be established, no write occurs and the caller knows why. |
| R3 | Only the user's global decision enables blanket auto-approval. Failed saves or cancelled retries cannot silently authorize another request. |
| R4 | Provider/auth lists and editing dialogs belong to the displayed project. Late responses do not affect a different project. |
| R5 | Automatic and manual compaction preserve source history, honor budgets and leave no stale pending task on cancellation. |
| R6 | Mention attachments, file moves and ambient provider credentials respect their intended boundaries. Check each independently; an equivalent existing implementation is a valid result. |

Outside this handoff: Cloud workspace migration, JetBrains/Desktop, CI publishing, Mercury/Next Edit retirement, new agent actions or tab UI, bulk dependency updates, and a general security audit. Keep `dustcode.*`, `.dustcode/`, local data isolation, native session tabs, worktree transfer, model/variant choices, retry and snapshot semantics. No production telemetry, storage migration or SDK replacement is planned.

---

## Planning Contract

- KTD1. Pin comparisons to the release SHA. For each upstream PR record the local call path, matching or failing test, disposition (`port`, `already covered`, `not shipped` or `blocked`) and check results. A matching version string or helper name alone is not proof. Compare the final tag, not just the first commit of a multi-fix series.
- KTD2. Re-read the actual delivery baseline before editing. `KiloProvider.ts`, provider actions/catalog, connection service, mode/model UI and session store/tests already have user changes. Do not stash, reset, overwrite, or bundle these. If a clean isolated implementation checkout is used, it does not include those edits: gate integration of overlapping units on the owner's intended baseline and rerun their tests there. Unrelated units can proceed. If lines or semantics conflict, pause only that unit.
- KTD3. Keep changes to shared OpenCode files minimal and annotated; prefer `packages/opencode/src/kilocode/` and the corresponding test tree. Keep the single shared backend, directory-bound requests and Dustcode-generated SDK. Do not hand-edit generated code. If an unexpected public API/storage change appears necessary, stop that unit and report the prerequisite.
- KTD4. For managed mutations, no guessed default on unknown IDs (user selected this over upstream-compatible root fallback). Preserve ordinary sidebar/editor behavior and proven inherited child ownership. This is deliberately stricter than #16515 for an unregistered managed session. Report this compatibility change in the changeset.
- Delivery order: start U1; take the independent backend protections of U6 next. U2 must establish ownership before U3 uses it. U4 waits for the retained-panel WIP baseline; U5 can proceed independently. Do not edit `KiloProvider.ts` concurrently in U2/U3/U4/U6. Check each slice before combining, then run the final artifact gate once on the combined result.

---

## Implementation Units

### U1. Dependency and artifact baseline

R1. Start here. Use the [release catalog and patch map](https://github.com/Kilo-Org/kilocode/blob/c0b44ac0b63b4c8354db3b36ac0ed19a552ccc56/package.json) and its `bun.lock` as references. Preserve Dustcode's workspace names, release-age policy and Bun `1.4.4`. The two lockfiles have different format versions. Regenerate locally, inspect resolved parent/child rows, then verify with a clean frozen install. Do not copy the upstream lockfile or broaden upgrades to make installation pass.

| Slice | Verified local -> target | Implementation and proof |
|---|---|---|
| MCP + HTTP ([#15430](https://github.com/Kilo-Org/kilocode/pull/15430), [#16210](https://github.com/Kilo-Org/kilocode/pull/16210)) | MCP SDK `1.31.0` -> `1.32.1`; Hono `4.12.12` -> `4.13.18`; MCP's `@hono/node-server` `1.19.17` -> `2.1.7`, Express `5.2.1` -> `5.3.0` | `packages/opencode/package.json`, root catalog/scoped overrides, `patches/` and lock move together. Replace the versioned patch with the released `@modelcontextprotocol%2Fsdk@1.32.1.patch` (Git blob `1339c1e3aca7729097884792433d29b097dac60f`); do not rename the old patch. Test CJS/ESM as consumed, OAuth scopes, paginated catalog, reconnect, and local same-origin vs cross-origin redirect policy without real tokens. Use `packages/opencode/test/mcp/{oauth-provider,catalog,transport,session-recovery}.test.ts` and `test/server/httpapi-mcp.test.ts`. |
| Separate Express branch ([#15816](https://github.com/Kilo-Org/kilocode/pull/15816)) | `friendly-words`' Express `4.22.2` -> `4.22.3`, `proxy-addr` `2.0.7` -> `2.0.8` | Use a parent-scoped override. Agent Manager's name generator imports `friendly-words`; do not upgrade that branch to Express 5. Record other parents from this PR separately rather than assuming every Express consumer uses the same major. |
| Markdown + serializers ([#15410](https://github.com/Kilo-Org/kilocode/pull/15410), [#15811](https://github.com/Kilo-Org/kilocode/pull/15811)) | DOMPurify `3.4.16` -> `3.4.17`; `seroval` and `seroval-plugins` `1.5.6` -> `1.6.12` | Update root catalog/overrides and direct pins under `packages/{ui,session-ui}/package.json`. Keep Solid's fork patch and check both serializer resolutions. Render benign Markdown and Mermaid in the webview, assert expected sanitized output and no loss of formatting. Do not modify sanitizer options to pass. |
| Vite, build-only ([#15412](https://github.com/Kilo-Org/kilocode/pull/15412)) | `7.3.5` -> `7.3.7` | Update root catalog/override and direct pins under `packages/{kilo-ui,kilo-vscode}/package.json`. Run `bun run build-storybook` from `packages/kilo-ui/`: a successful esbuild-based VSIX alone does not exercise Vite. |

Record a separate follow-up for each relevant remaining shipped parent (notably `shell-quote`, `node-forge`, XML parser, Playwright, Axios and Undici), with current/target, consuming feature and risk. If an independently confirmed, release-blocking advisory remains in the shipped artifact, flag the release to the owner rather than declaring it secure. Do not introduce the unrelated browser/toolchain upgrades as implicit dependencies of U1.

### U6. Tool and credential boundaries

R6. Approved additional scope: three independent, test-first changes. Do not make them contingent on finishing UI routing. Serialize edits in shared files with U2/U4. Use disposable files, synthetic credentials and local request preparation only.

| Released fix | Dustcode-specific delta | Acceptance |
|---|---|---|
| Mention attachments [#16485](https://github.com/Kilo-Org/kilocode/pull/16485) | The builder already checks lexical containment for a known workspace. Make `webview-ui/src/hooks/{file-mention-utils,useFileMention}.ts` use a known absolute active directory from `PromptInput.tsx`; publish effective changes on project activation/session clear in `KiloProvider.ts` and `AgentManagerProvider.ts`. Keep the backend's independent permission-aware read path. Paths in this row are under `packages/kilo-vscode/`. | For new and restored mentions: unknown/blank/relative root produces no attachment but keeps styled text. A contained fixture resolves once; an outside fixture does not. A filesystem root is a valid root. After switching A to B no path is resolved against stale A. Extend `tests/unit/{file-mention-utils,use-file-mention,kilo-provider-load-messages}.test.ts` and cover Agent Manager activation. |
| Patch move destination [#16498](https://github.com/Kilo-Org/kilocode/pull/16498) | In `packages/opencode/src/tool/apply_patch.ts` external-directory checks already cover both endpoints; `edit` permission patterns and Agent Manager mutability checks must cover the destination as well. Use `src/kilocode/agent-manager/protection.ts`, including Dustcode's own protected paths. Preserve review/preview metadata. | `test/tool/apply_patch.test.ts`: a mixed update and move requests approval for deduplicated sources and destination before any write. If any endpoint is denied/protected, none of the fixture files change. An allowed move works with the same preview. Retain `test/kilocode/{agent-manager-protection,review-patch}.test.ts`. |
| Provider credential audience [#16480](https://github.com/Kilo-Org/kilocode/pull/16480) | Apply released endpoint rules to **both** Vertex OpenAI-compatible adapters (`packages/core/src/plugin/provider/google-vertex.ts`, `packages/opencode/src/provider/provider.ts`); preserve stored service-account support. Align Azure derived resource and Vertex region validation across `packages/{core,llm,opencode}`. In `packages/llm/src/providers/cloudflare.ts` distinguish provider key, explicit gateway credential, and ambient gateway credential. Do not globally disable custom endpoints. | Request-preparation tests: standard/regional/mTLS Vertex endpoints retain supported auth; a custom host triggers **zero** Google token lookups. Explicit custom endpoints still work without ambient tokens. Blank endpoint options use normal derivation; bad derived regions/resource names fail before transport without hiding unrelated models. Only the canonical Cloudflare gateway receives the environment gateway credential; explicit custom gateway auth/provider-key combinations keep working. Extend `packages/{core/test/plugin/provider-google-vertex,llm/test/provider/cloudflare}.test.ts` and `packages/opencode/test/kilocode/provider/cloud-auth.test.ts`; adapt released `provider-endpoint`, `endpoint-options`, `vertex-auth-fetch` cases. |

Additional acceptance for U6: if a draft survives A -> B and both projects have a `note.txt`, do not silently attach B's file for a mention selected in A. Retain its styled text with no attachment unless its origin matches the send directory. Vertex must check the actual outgoing URL before ambient credential lookup, not just the configured provider name. Distinguish an absent Cloudflare credential from an explicit one that fails to resolve: report the latter, do not silently substitute an environment token. Verify separate provider and gateway headers can coexist on the canonical endpoint.

### U2. Authoritative project and request routing

R2. Use [#16515](https://github.com/Kilo-Org/kilocode/pull/16515) as a behavioral reference. `packages/kilo-vscode/src/KiloProvider.ts` currently sends an explicit directory for revert/unrevert, but the value comes from `getWorkspaceDirectory`, which can fall back to the root outside native mode. Passing a nonempty directory is not proof of ownership. Keep the permissive helper for display and ordinary workspace reads; make writes fail closed without changing global read behavior.

**Resolver contract.** Resolve once, at the pending write, and pass that directory to the SDK. Native scope must validate effective target and live placement (including explicit Local and synced children). An exact host-qualified route wins even if its raw ID collides elsewhere. A `null` route means unresolved ambiguity: no raw-ID cache fallback. `undefined` in a managed panel permits only verified ownership, e.g. a known inherited child directory bound to its validated parent; otherwise stop. `undefined` with no manager route service is not a managed collision: retain ordinary tracked session/backend metadata and legitimate single-workspace behavior, including restored-binding checks. An ordinary `nativeSessionTab` is not necessarily a manager `nativeSessionScope`. Do not use raw `isSessionRouteAmbiguous` as the sole gate.

| Write boundary | Required behavior on uncertainty |
|---|---|
| Revert/unrevert, queued message deletion, compact, rename | Fail the checkpoint rather than returning successful `undefined`. Return correlated `deleteMessageResult` with `success:false`, do not clear another session's row, and do not publish success. Revalidate native rename after the input dialog. |
| Unqualified session deletion | Check before **both** process stop and session delete. No pruning or `sessionDeleted` on refusal. Reconcile any optimistic row removal. Leave the separate qualified history-delete path (`src/agent-manager/project/delete-session.ts`) and freshly created-session cleanup intact. |
| Stop/tree-stop and historical resubmit | Invalidate a local retry on Stop without reporting a successful backend abort. Preserve ordinary moved-run multi-owner cleanup in `src/kilo-provider/abort.ts` but never fan out to a different project with the same raw ID. Keep close-sweep refusal silent; manual Stop gets feedback. In `src/kilo-provider/resubmit-message.ts` bind lookup, stop, revert and send to the same validated target; routing refusal stops the sequence. Do not interpret every ordinary `stop=false` as failure. |
| Permission/question replies and rejection | Trust an actual directory-bearing SSE event or scoped `list` (never `global`, cwd, current chat or a claim as evidence). Validate recorded request ownership and native scope before replaying a claim, persisting permission rules, dispatching reply/reject, or scheduling a follow-up. Live producers must not promote a guessed directory into an origin record. Question origins currently track only directory: retain associated session ID from list/SSE when available, including cleanup, so a known mismatch is refused. A valid recorded origin may resolve a raw-ID collision. A 404 recovery may retry only in a permitted, proven directory. |

Test first under `packages/kilo-vscode/tests/unit/`: `kilo-provider-route-integration`, `kilo-provider-load-messages`, `agent-project-route`, `agent-history-delete`, `resubmit-message`, `permission-recovery`, `question-handler`, `connection-service-question` (all `.test.ts`). Use real route fixtures: two projects with a colliding ID, a third project visible, an exact qualifier, unique inactive worktree, lost binding, ordinary sidebar, explicit Local, trusted child, unknown managed ID and a stale raw-ID cache. Each refused path sends **zero** mutations (including preparatory calls), yields exactly one explanation where interactive, settles the originating UI once, and leaves the intended prompt retryable. Check native early rejection before dispatcher interception as well as the shared handlers. Keep valid, scoped recovery and read-only lookup intact. Resume, fork, and independent process-stop-on-switch are outside this bounded backport.

### U3. Auto-approval, without overriding user intent

R2/R3. Depends on U2's authoritative request route for dispatch. References: [#16453](https://github.com/Kilo-Org/kilocode/pull/16453), [#16518](https://github.com/Kilo-Org/kilocode/pull/16518). [#16414](https://github.com/Kilo-Org/kilocode/pull/16414) is already implemented: `replyOnce` checks continuation before every attempt; `packages/kilo-vscode/tests/unit/auto-approve.test.ts` already asserts cancellation with one reply. Do not replace this controller or remove the sandbox-escalation/skill-shell exclusions.

1. Make `dustcode.autoApprove.enabled` application scoped in `packages/kilo-vscode/package.json`; read only `inspect(...).globalValue === true` and write only `ConfigurationTarget.Global` in `src/commands/toggle-auto-approve.ts`. Never copy a workspace value into user settings, delete settings files or import Kilo's key. Document both effects: workspace-only true stops enabling auto-approval; an explicit user true previously masked by workspace false takes effect. Do not alter CLI pattern rules.
2. Serialize preference writes. Enabling and notifying views happens only after a successful save; disabling invalidates pending retries immediately. Rejected enable stays off; rejected disable keeps this process off and explains that the saved preference might re-enable approval after restart. New asks during a pending enable must remain manual until persistence succeeds. Check rapid toggles and per-directory/request/generation deduplication with deferred promises.
3. Inspect both `src/extension.ts` activation/drain and `src/KiloProvider.ts` live dispatch: neither may manufacture an owner from workspace/CWD. In `src/kilo-provider/handlers/permission-handler.ts`, verify settlement with the existing bounded helper in the same directory. A cancelled/404 automatic attempt must not claim approval; an uncertain outcome cannot silently dismiss a still-pending card. Preserve manual stale handling and avoid presenting a prompt already confirmed as resolved. Use `tests/unit/{auto-approve,permission-recovery}.test.ts` for successful, failed and interrupted flows.
4. Explain the user-wide scope at the toggle, including already-pending requests in other tracked projects and the sensitive exclusions. Cover configuration-change notifications during a save and reconnect after a failed disable. Neither may start a drain from an old saved `true`; a matching configuration event alone is not confirmation that the pending enable write succeeded.

**Separate follow-up, not implicit scope:** [#16479](https://github.com/Kilo-Org/kilocode/pull/16479) changes persisted allow/deny **rule deletion in the dock**, not the blanket switch. Settings deletion already exists; the dock, SDK and server currently do not carry removal-only intent end-to-end. Do not backport just a visual uncheck. If separately scheduled, include rule provenance, JSONC ownership/comments, API schema, regenerated SDK, rebuilt CLI, restart tests and version compatibility in that change.

### U4. Retained Settings panel and provider credentials

R4. Port only the missing semantics of [#16452](https://github.com/Kilo-Org/kilocode/pull/16452). Integrate after the owner resolves the overlapping provider/model WIP. Read its actual diff again; do not lose early tab startup, coalesced reads, same-directory cache, selected model/effort, or custom provider testing.

1. `packages/kilo-vscode/src/KiloProvider.ts`: bind reads, writes, cached replay and displayed rows to the Settings project's directory and connection generation. Currently requests use `getWorkspaceDirectory()` while results can be labelled `settingsDirectory()`; `setProjectDirectory` does not invalidate all provider state. On A -> B invalidate A rows/auth/key state and start a B read. Late success **and** failure from A are ignored; even an A -> B -> A switch must reject stale requests from the first selection.
2. In `src/provider-actions.ts`, webview `src/context/provider.tsx`, provider dialogs and model selector, keep actions tied to the originating scope. Close provider-specific dialogs on project change without closing unrelated dialogs. A failed B load shows an explicit error even if a model is selected; a refresh failure in unchanged B can keep its valid data. Do not display cached A data as B, even on an offline replay.
3. Under `packages/kilo-vscode/tests/unit/`, extend `kilo-provider-provider-refresh.test.ts`, `kilo-provider-catalog.test.ts` and `model-selector-lifecycle.test.ts`. Switch a retained Settings panel A -> B **without changing the VS Code root**, delay both outcomes from A, test offline/reconnect, selected model, open dialogs and attempted save. Test A -> B -> A and ordinary sidebar/native startup. Check if selector fixtures have the current `status()` accessor before editing them. Use synthetic auth flags, not secrets.
4. Project-bound UI does not mean project-local credential storage. Preserve intentionally global custom-provider config and shared `auth.json`. Submitting an old A dialog after switching to B must produce **zero** writes. If a valid save already left A before the switch, ignore its stale UI result in B; do not roll back a completed global write or introduce per-project secret storage.

### U5. Compaction threshold, cancellation and summary integrity

R5. Start from [#15479](https://github.com/Kilo-Org/kilocode/pull/15479) (`ccf958a`), then [#14976](https://github.com/Kilo-Org/kilocode/pull/14976) (`b209860`). These can be two reviewable changes. They do not depend on provider UI changes.

1. In `packages/opencode/src/kilocode/session/overflow.ts`, replace double-counting with the verified baseline: max(previous usable provider report, current overhead) plus new tail. Keep the no-report estimate, usable-window safety cap, disabled-auto and continuation cases. In `test/kilocode/session-overflow.test.ts` (relative to `packages/opencode`), a 200k window at 80%, tail 1k and overhead 27k must not compact at reports 131k or 158,999; at 159k it must compact, assuming usable capacity >=160k.
2. In `src/kilocode/session/compaction-chunks.ts`, distinguish unknown context from zero usable budget; do not issue one summary request per ordinary message. Keep provider overflow recovery bounded. Test both a modest session with unspecified model limits and a provider that actually rejects the input. Do not treat an output-limit error as evidence of an oversized input.
3. In `src/session/prompt.ts`, `src/kilocode/session/prompt.ts` and `src/session/compaction.ts`, settle the specific interrupted task. Only a finished, successful summary is a pruning boundary. Test Stop both before the summary assistant exists and after it has been persisted. On the next prompt `KiloSessionMessageOrder.latest(...).tasks` must not schedule that cancelled task again. Preserve unrelated pending work, original messages and the existing early-abort contract (`test/session/compaction.test.ts`). Do not manufacture a successful summary to clear the task.
4. Remove the artificial chunk-worker output ceiling without removing provider/runtime/remaining-window limits or changing split thresholds. Exercise single-pass, chunk and reduce `finish=length`; incomplete text cannot become a successful summary or hide history. Bounded fallback may succeed; on terminal failure emit one visible retryable error, retain history and preserve an actual provider error if present. Use `test/kilocode/session-compaction-cap.test.ts`, `session-compaction-chunks.test.ts`, `session-pruning.test.ts` and local HTTP `TestLLMServer`, not paid models. Adapt upstream settle/unknown-context tests; also keep Dustcode extension `tests/unit/session-compaction.test.ts` green.

---

## Verification Contract

Run tests on the implementation checkout, not against an installed global Kilo CLI. Use deterministic barriers for retries/switches and temp projects with synthetic data. Record red/green evidence for changed behavior or an existing passing contract test for an intentional no-op. No production account, external credential or secret-bearing log is required.

Before packaging, retain any previous tested VSIX and its checksum outside the packager's `out/` (the packager clears it). After hashing the candidate, install **that exact file by path** in disposable VS Code user-data/extensions directories and isolated Dustcode backend state. Do not use a launcher mode that repackages the VSIX between hashing and smoke testing.

| Working directory | Applicable checks |
|---|---|
| `packages/opencode/` | `bun test` with the specific `./test/...` paths for the unit; `bun run typecheck` for backend changes. Never run bare `bun test` at repo root. |
| `packages/kilo-vscode/` | Focused `bun test ./tests/unit/<file>.test.ts`, then `bun run typecheck`, `bun run lint`, `bun run test:unit`. Run `bun run knip` and `bun run check-kilocode-change` for extension changes. |
| `packages/core/` and `packages/llm/` | Run the named provider suites and each affected package's typecheck for U6. Test explicit credential-resolution failures and header roles without printing header values. |
| Root | `bun run script/check-opencode-annotations.ts --worktree` for shared OpenCode diffs; `bun run script/check-opencode-promise-facades.ts` for service adapters. Run `bun run typecheck:vscode` for cross-package work and `bun run lint`. |
| Root, artifact gate | Clean frozen install using the pinned Bun version; `bun run build:vscode --force` with `CLI_DIST_DIR` unset and no version override for a fresh backend. Verify SHA-256 and byte length match for the freshly built platform binary, extension staging binary and extracted `extension/bin/kilo[.exe]` in the new VSIX. Verify VSIX hash against new SBOM evidence and check dependency resolutions; an old cache stamp, outer version or SBOM alone is insufficient. Smoke the resulting VSIX in an isolated profile with temp projects A/B. Keep existing Linux checks and platform packaging matrix (`.github/workflows/test-vscode.yml`); record unavailable platforms/checks rather than claiming they passed. |

---

## Definition of Done

Every in-scope item has a disposition, named evidence, and passing applicable gates. An unverified artifact, failing permission/ownership test, changed SDK without its backend, or unresolved overlap blocks that slice. Group release notes by user-visible change using Dustcode changeset names (`dustcode`, `@kilocode/cli` as applicable), not the upstream extension name. Do not bump version to 7.8.40 to signal completion.

For rollout, validate each slice independently before combining. Retain the prior tested VSIX; if a candidate regresses, withhold that candidate and back out only the affected slice before rebuilding. Do not silently re-enable workspace auto-approval, weaken security boundaries, roll back user data, or call a rollback to a known older dependency a security fix. Report the baseline, accepted/skipped/deferred PRs, tests run and residual risks to the owner.
