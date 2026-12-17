# Card 42B S2b-5 · Workbench timeouts

The reference is main `4efae9e0c31880cdc562112fcff730c099ace621`. The candidate is the uncommitted slice on that revision. Checks below used Node 24 and PostgreSQL 18.6 with owned synthetic fixtures.

## Census

| Tree | Implementation modules | All exception locations | Server catch/rejection handlers | PC handlers | Shared handlers |
| --- | ---: | ---: | ---: | ---: | ---: |
| Main | 653 | 8,166 | 950 | 472 | 0 |
| Candidate | 654 | 8,186 | 953 | 472 | 0 |

The [TSV](42b-timeouts-census.tsv) contains one row per catch clause, Promise `.catch` handler or second `.then` argument. The additional handlers distinguish a failed authorization recheck, a failure reaching the authenticated HTTP boundary, and waiting for sibling queries before recovery. The generator visits the TypeScript syntax tree in source order across server source/scripts, PC source and shared code. It follows local runtime imports from named entry points and known injected HTTP query ports for the caller column. Standalone modules retain their own boundary. The disposition describes the branch's decision or its exits. `static` means there is no individual proving case cited for that row. The wider location count also includes throws/rejects, error and response mappings, listeners, literal failure results and terminal receipt UPDATEs. Only the handlers produce TSV rows.

SHA-256 **0c74e81feb0e13d2265655f533156638bd3754a3d4426cc39a1796fb18e427d4**. From the repository root, the following commands reproduce the attachment and both counts. The revision argument reads blobs directly from Git.

```sh
note=docs/db/evidence/v232-card42/42b-timeouts.md
census=docs/db/evidence/v232-card42/42b-timeouts-census.tsv
awk '/^```javascript census-generator$/{p=1;next} p&&/^```$/{exit} p' "$note" | node - > "$census"
shasum -a 256 "$census"
awk '/^```javascript census-generator$/{p=1;next} p&&/^```$/{exit} p' "$note" | node - 4efae9e0c31880cdc562112fcff730c099ace621 > /dev/null
```

## Dispositions corrected

| Site | Result and proof |
| --- | --- |
| Required workbench READs | The authenticated dispatcher binds the original Cookie proof. An unhandled transient checks the Cookie; a resource-aware query boundary also runs its own final READ. The route table distinguishes these cases, including faults mapped before either check. |
| Schema probes | Incident internal notes, public progress, owner transfer and delivery catalogs, and Ticket assignment, completion, reopen, return-to-dispatch and unassign markers propagate query failures in required READ scope. Missing objects and completed marker/catalog mismatches keep their feature result. Follow, personal-read, supplement and schedule checks already propagate failed queries. The assignment and incident schema cases inject real `57014` before and after loss of access. An absent assignment marker has a separate control. |
| Member Reporter | The ownership check re-authenticates the original OAuth session, resolves its current identity mapping and checks the public reference, original source, ownership and retention in a fresh PostgreSQL read-only transaction. The same predicates support Bot and verified manual sources. Both lock clauses are disabled for this check. The normal entry's denial audit remains on its original transaction. |
| `visitErrorGraph`, `appendRealtimeEvent`, `listConversations`, media `handler` | The classifier stops at a typed business decision, including one inside a wrapper. Realtime append preserves the original decision. Legacy conversation list and employee media return canonical 503 for an actual database transient. Media validates its existing P2-016 adapter status/code before inspecting diagnostic causes. An ordinary 403 with a nested `57014` stays 403. |
| Invalid READ inputs | Ticket event, assignment-history and reporter positions use int4 bounds. Incident, conversation and SSE positions retain BIGINT range. Invalid SQL input or a time-contract exception maps to the route's 400. Board/item, signed search/notification positions, manual review, supplements, and legacy list/item inputs keep their main-side successful forms. The next table records the compatibility decisions. |
| SSE/HTTP | `serveRealtime` handles a revoked Proxy as a denial. Bootstrap and search HTTP also use guarded type checks. The contract accepts the five host and three SSE 503 codes, including both the simple host envelope and fallback envelope. The HTTP schema test requests all eight and rejects undeclared codes. |

Primary regression cases are in the [S2b-5 decoder unit tests](../../../../tests/card42b-s2b5-read-inputs.test.mts), [PG18 HTTP tests](../../../../tests/card42b-s2b5-read-inputs.integration.test.mts), [P2-006 host tests](../../../../tests/p2-006-workbench.test.mjs), [classifier tests](../../../../tests/transient-storage-failure.test.mts) and [realtime append tests](../../../../tests/p2-003-realtime-event-log.test.mjs).

## Authorization coverage on a failed READ

`Cookie` below means the original staff session ID, principal ID, active state, recorded absolute expiry and configured idle lifetime. The production authentication adapter supplies a SELECT-only predicate. A second active Cookie for the same principal cannot satisfy it. A session-capable Cookie adapter without a proof fails closed. The loopback adapter checks its immutable issued session's expiry. Bearer and principal-only contexts use their existing principal and object checks. For unhandled transients the dispatcher checks the Cookie before resource SQL: all GET/HEAD routes, the search, Activity batch-view and people-profile POSTs, and any unclassified authenticated route. Only explicitly named mutations are exempt from this outer recovery; business denials retain their own status and code.

Paths omit `/api/`; reads use GET unless indicated. The [PG18 matrix](../../../../tests/card42b-s2b5-read-inputs.integration.test.mts) exercises admission, canonical storage failure, revoked original Cookie, revoked principal, a second storage failure and applicable role/object loss for its named cases, not every possible fault site. Its observer covers pool and checked-out client queries, allowing SELECT/read CTEs and transaction controls but rejecting DML, locking SELECTs, sequence mutations and advisory locks. The [dispatcher test](../../../../tests/p2-006-workbench.test.mjs) separately drives every production dispatch rule with a pre-handler transient, including the default for a future route; it does not claim resource coverage. Separate concrete handler tests drive all three read-only POST routes and representative GET requests with an interrupted query and an active or revoked Cookie. The GET wildcard cannot enumerate arbitrary future handlers.

| Route or query consumer | Session | Principal and role | Resource checked after failure | Proving cases |
| --- | --- | --- | --- | --- |
| `workbench/bootstrap`, protected app shell, `lifecycle/bootstrap`, `workbench/profile`, `workbench/service-catalog` | Cookie | Current staff actor and roles | Own bootstrap or staff catalog admission. The profile rechecks the original principal’s verified directory identity with the display-name update disabled. | Staff bootstrap, lifecycle bootstrap, service catalog, own profile. Profile binding loss returns its own 401 after the interrupted UPDATE. The shell uses staff bootstrap. |
| `workbench/people/profile` POST; `workbench/media/web/{id}` GET/HEAD; `workbench/media/attachment/{id}` GET (HEAD returns 405 on main and here) | Cookie | Original session only at the dispatcher | No target profile or media lookup is repeated by the dispatcher. Media propagates pre-header storage transients after cleanup; an already-started stream is closed. | Target profile SQL cancellation; GET/HEAD media port failure with active/revoked Cookie; adapter business 403 with transient cause. |
| `workbench/board`, `workbench/search` GET/POST | Cookie | Current actor and reader scope | Already selected card keys, including the page sentinel. Search preserves its cursor anchor when selection has not completed. | Board, search, T41 current/final-scope suites |
| `workbench/items/{kind}/{id}` | Cookie | Current card reader | Requested canonical route and its original item/intake identity | Item detail, PG lock/revoke/cancel, reported-time snapshots |
| `tickets`, `tickets/{id}`, children `events`, `reporter-contact`, `deliveries`, `eligible-principals`, `responsibility`, `assignment-history`, `related-conversations` | Cookie | Staff role and current Ticket scope | Collection admission or exact Ticket. Both responsibility queries and the assignment marker are inside the boundary. Directory enrichment keeps its optional result. | Ticket list/detail/children, responsibility owner, assignment schema, S2b-3 reporter/delivery; PG18 related-conversation sibling finished and released its client before the first Cookie recheck. |
| `tickets/{id}/assignment-targets` | Cookie | Current Ticket assignment action | Ticket and each explicitly selected active team/eligible principal | Assignment groups, selected assignment group, real lock cancellation |
| `tickets/{id}/takeover-targets` | Cookie | Current worker and Ticket role | Ticket and the explicitly selected active team. An interrupted catalog probe enters the protected read. A confirmed missing marker keeps the feature error. | Marker failure, team loss and missing-marker control |
| `conversations`, `conversations/{id}` and `items`, `deliveries`, `eligible-principals` | Cookie | Current worker, conversation VIEW | List scope or exact Session, eligible-person access and current visibility | Legacy conversations/detail/items/deliveries/eligible-principals |
| `workbench/conversations`, `workbench/conversations/{id}` and the same three children, `{messages,internal-notes}/commands/{uuid}`, `workbench/items/{kind}/{id}/conversations` | Cookie | Current worker, Session VIEW, original sender for receipts | Retained Session/item relation, requested receipt purpose and any bound supplement. The full read-only projection includes enrichment and receipt lookups. | Workspace list/session/children/receipts, item conversations |
| `workbench/conversation-inbox`, `workbench/conversations/summary`, `workbench/conversations/{id}/related-sessions`, chat detail/items/deliveries | Cookie | Current worker, roles and teams | Eligible Session relation and requested Session for object routes. A signed inbox continuation also proves the original filtered contact anchor, position and scope without fetching page messages. | Inbox, moved continuation, inbox summary/chat and workspace related/chat variants |
| `workbench/source-groups` | Cookie | Current ADMIN | Observed groups collection | Source group ADMIN, P2-006 role change |
| `manual-reviews`, `manual-reviews/{id}`, `commands/{uuid}` | Cookie | Current worker and authorized journeys | Requested review, current material and canonical route where workspace projection is enabled. Receipt is scoped to review/actor/purpose. | Review list/detail, manual receipt |
| `manual-reviews/{id}/resolve-and-start-context`, `resolve-and-start/related-sessions/{session}`, `resolve-and-start/commands/{uuid}` | Cookie | Current review access, role and applicable team | Review material, selected team or exact related Session on the canonical Ticket, original receipt and any recorded result Ticket | Review start context, related Session and receipt |
| `contact-journeys/{id}`, `legs`, `decisions` | Cookie | Staff Ticket scope | Exact journey and current linked Ticket predicate | Journey detail/legs/decisions |
| `tickets/{id}/{request-information,wait-vendor,resume,dismiss,restore,reopen,internal-notes}/commands/{uuid}`, `conversation-handling-commands/{uuid}` | Cookie | Current actor, Ticket READ and original receipt purpose | Exact Ticket and actor-scoped action/UUID. The failed read-only transaction releases before the next one. | Ticket receipt, waiting/restore, reopen and conversation-handling receipt rows |
| `tickets/{id}/follow-up-schedule/commands/{uuid}` | Cookie | Current Ticket reader | Repeat the read-only Ticket and actor/UUID/purpose lookup after rollback. | Handler loses only team membership while the original Cookie stays active. |
| `{tickets,intakes}/{id}/closure-history`, `intakes/{id}/closure-context`, `intakes/{id}/{close,restore}/commands/{uuid}` | Cookie | Staff Ticket or retained Intake READ | Requested Ticket/Intake, canonical relation, scoped receipt | Closure history and intake context/history/receipts |
| `workbench/items/{kind}/{id}/read-position`, `commands/{uuid}` | Cookie | Current worker and personal identity | Requested/canonical item and retained material. Receipt repeats the bounded actor/UUID/material lookup and uses its original UNKNOWN rule. | Personal material/receipt |
| `tickets/{id}/supplement-follow-up`, `material?source_ref=…&revision=…`, `commands/{uuid}`; summary query | Cookie | Current staff and Ticket READ | Exact material uses the same Ticket/intake/journey relation, source, revision, Web binding, Bot/Web retention and termination predicates. A recorded disposition rechecks its bound material. | Supplement page, binding loss, expired binding, receipt binding. Parent Ticket stays readable. |
| `notification-exceptions` | Cookie | Current staff principal | Selected Ticket and Session parents, plus the selecting role/team snapshot for Incident candidates. | List matrix and ADMIN to HANDLER change during the final read |
| `notification-exceptions/{domain}/{parent}/{delivery}` | Cookie | Current staff and applicable parent/purpose | Repeats the exact visible delivery/parent lookup and retained source display. | Detail matrix uses Ticket delivery; the independently probed incident detail denied the demoted reader. |
| `incidents`, `incident-candidates`, their `/{id}` details | Cookie | Current staff; broad and narrow incident projections follow current role | Incident and its linked reports/Tickets, or candidate's decision and currently visible source material | Incident/candidate lists and details |
| `incidents/{id}/{events,reports,linkable-reports,subscriptions,notifications,direct-destinations}`, per-subscription direct destinations | Cookie | Current incident READ, broad role or ADMIN as required by child | Exact incident, role-scoped child collection and any subscription filter | Incident child matrix and subscription destinations |
| `incidents/{id}/{owner-transfer-targets,internal-notes,public-progress}`, `public-progress/{publication}/deliveries` | Cookie | Current broad role and allowed incident scope for this purpose | Incident, operation purpose and exact publication when requested | Owner targets, note schema and lock cancellation, public progress/deliveries |
| `{incidents,incident-candidates}/{id}/commands/{uuid}` | Cookie | Current actor and action-specific broad/ADMIN/assigned-reader authority | Actor/UUID, incident/candidate, recorded purpose, related report or resulting incident | Incident/candidate receipt and PG receipt-identity cancellation |
| `reporter/bootstrap`, `reporter/tickets/{ref}`, `timeline` on the legacy host | Bound Reporter Cookie | Current grant-session owner | Original active session, ticket/public reference, expiry and binding; own 401 on lost grant | Legacy detail/timeline matrix and reporter-surface suite |
| `reporter/tickets/{ref}`, `timeline` on member host | Original OAuth Cookie | Current member and identity mapping | Exact owned retained reference, Bot or verified manual source | Member detail/timeline matrix (Bot), existing verified manual-source contract. Recheck attempted zero writes. |
| Activity edit authorization and projections of an existing edit lease using `activityReviewReferences` | Cookie | Current card reader | Selected item identity and review references at this helper. The enclosing operation also checks lease-edit purpose. | READ proof shared with item detail. Whole lease mutation and peer-lease pruning are outside this matrix, owned by Workbench Activity/T39. |

## Decoder compatibility

| Decoder or route on main | Candidate behavior |
| --- | --- |
| Legacy conversation list/items `integer` used `Number` plus integer/range checks and the empty default. | Identical limit and SQL bind for `01`, `1.0`, `+1`, spaces, exponent, base-prefixed integers and empty input. Fractions, zero and overflow remain 400. |
| Optional cursor presence in board/item, ticket list/events/related conversations, manual review, reporter timeline, legacy conversation, incident pages, personal materials, source groups and supplements. | Empty means first page wherever main skipped it. Routes whose own decoder already rejected empty retain that behavior. An actual corrupt nonempty cursor still reaches its decoder. |
| P2-006, P2-012 and P2-016 query-key handling, and SSE scope. | Main's existing allowlists, first value for accepted repeated keys, ignored extras on legacy conversation children, and previously ignored SSE query keys are preserved. Existing strictly closed handlers keep their duplicate rejection. Legacy reporter **timeline** now rejects repeated cursor or limit in either order, per review 7. |
| Board/item, signed search, ticket list, reporter timeline, manual-review and supplement civil timestamps. Incident keysets also used a UUID, Gregorian timestamp or positive BIGINT text, as applicable. | Same valid dates, UUIDs, scope and filters. Malformed date/SQL cast errors return cursor 400. Legacy conversation's offset timestamp specifically changed from 500 to 400. |
| Ticket event/reporter ordinals used PostgreSQL int4. Assignment history already used bounded `versionP2016`. Incident versions are positive decimal BIGINT text. | Ticket events retain zero, reporter/assignment start at one. Int4 max and the incident BIGINT max are accepted. Overflow, negative or fractional positions receive 400. |
| `limitP2016` admitted certain non-string values through numeric conversion on internal calls. | Its string syntax and range are unchanged, and `true`, `[1]` and `1n` continue to produce 1. |
| Legacy conversation sequences converted number/string/bigint to decimal text. Inbox/chat and SSE already had canonical BIGINT string bounds. | Preserve the converted value up to BIGINT max, including an integral JS number above the safe-integer limit whose decimal text fits. Actual SQL overflow gives 400. Inbox filters and both search request transports retain their prior rules. |
| Board item record IDs accepted empty or unpaired UTF-16 within 100 code units. Supplement source positions were bound as PostgreSQL text. Source-group search kept its trimming, length and control-character rules. | Preserve those successful forms, including longer supplement source text within the outer cursor budget. A NUL in a scalar or PostgreSQL array element gives 400. An escaped NUL inside a JSON object retains its text serialization. |
| Signed notification timestamps used PostgreSQL's local timestamp parser, with up to six fractional digits. | Preserve the literal position, including fractional seconds, a valid leap second and exactly 24:00:00. Invalid civil dates or a time beyond the end of day give 400. |
| Incident public-progress deliveries resolved the parent before validating the publication UUID. | A missing parent plus either 36 zeros or a well-formed publication ID returns main's 404 `P2_012_NOT_FOUND`; the same odd ID under an accessible parent returns 400 `P2_012_INPUT_INVALID`. |

## Original review findings tracked in #266

- Review r3 #2 — **42D / READ recheck follow-up**: select incident notification exceptions, demote ADMIN to HANDLER and cancel the final check; observed storage 503 instead of the uninterrupted `403 P2_016_FORBIDDEN` (subsequent list empty; exact delivery 404).
- Review r3 #3 — **42D / READ recheck follow-up**: remove Ticket team access during a follow-up schedule receipt lookup (`57014`); observed storage 503 after only the Cookie check instead of `404 P2_016_NOT_FOUND` on the same receipt.
- Review r3 #4 — **42D / READ recheck follow-up**: cancel the takeover-targets catalog probe; active or revoked Cookie gets `503 P2_016_ASSIGNMENT_UNAVAILABLE` with no recheck, instead of `503 WORKBENCH_STORAGE_FAILED` or `401 WORKBENCH_UNAUTHENTICATED`, respectively.
- Review r4 #1 — **42D / READ recheck follow-up**: the dispatcher test derives expectations from the classification rules and substitutes the handlers, so it cannot detect a new read-only route that handles its own storage fault or is misclassified as a mutation. A reviewer probe added such a route; the test passed while a direct request with an in-flight Cookie revocation returned storage 503 instead of 401. The follow-up should exercise the concrete registered handlers.
- Review r3 #6 — **42D / READ recheck follow-up**: change a server-issued inbox cursor's anchor timestamp and interrupt its second-page read; observed storage 503 instead of the next request's `400 WORKBENCH_CURSOR_INVALID`.

The original failures below the storage boundary returned no business data. The reruns exercise the four interrupted reads above and preserve the denial, missing-marker and second-interruption controls. The dispatcher regression also checks concrete handler responses independently of the classification table.

## Open
**Review 3 · 42D / board cursor follow-up.** On both main and the round-1 candidate, give a HANDLER 24 additional valid team memberships (the reproduction used 56-character team IDs), then request `GET /api/workbench/board?column=pending&limit=1`. The first page returned 200 and a 2,351-character cursor. Following it verbatim returned `414 WORKBENCH_REQUEST_INVALID`. Ordinary-scope pagination returned 200. The cursor encodes the team list, and the host enforces its whole-request-target budget. The format change belongs to the named follow-up.

**Workbench Activity / T39.** The selected review-reference query checks the item and reader. Full cancellation coverage for peer editing leases in `GET /api/workbench/items/{kind}/{id}/activity`, `POST /api/workbench/activity/batch-view` and edit-lease renewals remains open with the Activity owner. These paths can prune in-memory leases. A successful dispatcher proof is not a peer-lease recheck.

H5 owns the two media idle-transaction cases (storage deletion and a second authorization connection). Database maintenance owns migration file I/O across an open transaction. Delivery workers retain reconciliation for unknown provider side effects. [Role boundaries](42b-role-timeouts.md)

## Issue 233

The eight tracker findings have fixes on main. The table identifies the owning function and the specific proving cases. [Issue 233](https://github.com/peterkis/Fault-Reporting-WeCom-Assistant/issues/233) · [S2b-1 HTTP cases](../../../../tests/card42b-s2b1-transient-boundary.integration.test.mts) · [S2b-2 receipt cases](../../../../tests/card42b-s2b2-receipt-writers.integration.test.mts)

| Finding | Disposition on main | File, function and proving case |
| --- | --- | --- |
| HIGH 1 · malformed directory proof consumes UUID | Fixed in S2b-2. Incomplete evidence yields retryable unavailability, zero terminal receipts and successful recovery after restoration. | `workbench-reporter-verification.parseReporterVerification`, `workbench-manual-reports.verifyForCommand` · C & D and R2-2/3/6 |
| HIGH 2 · lost COMMIT reply followed by stale-version rejection | Fixed in S2b-2. Current authorization precedes the actor-scoped replay lookup. A stored send replays after the session version advances. | `p2-004-communication-core.commitExternalMessage/commitInternalNote` · E & H |
| HIGH 3 · explicit storage outage becomes terminal ticket failure | Fixed in S2b-2. Storage failure in the business savepoint rolls back the outer transaction. | `p2-016-ticket-command-ledger.isCommandStorageFailure/execute` · A1, A2 and A3 |
| MEDIUM 1 · confirmed version conflict replays as 503 | Fixed in S2b-2, including the #232 decision for stored forbidden. Version conflict replays as 409 and forbidden as 403. | `workbench-manual-reports.manualReportFailureStatus` · C & D and R2-2/3/6 |
| MEDIUM 2 · missing quoted item receives retryable storage result | Fixed in S2b-2. The named message-reply FK maps to request-invalid 400. | `p2-004-communication-core.mapStorageError`, `p2-006-workbench-command-facade.mapPortFailure` · E & H |
| MEDIUM 3 · hand-entered invalid UTF-16 accepted | Fixed in S2b-2. The manual input validator rejects the text before JSONB or the receipt write. | `workbench-manual-report-source.text` · H |
| MEDIUM 4 · bad board time and numeric command ID return 500 | Fixed in S2b-1. S2b-5 extends the boundaries to related READ decoders. | `web01-workbench-query.list`, `p2-006-workbench-http.validateWriteRequest` · S2b-1 malformed board/detail cursor and numeric command ID, S2b-5 READ inputs |
| MEDIUM 5 · adapter storage outage becomes 401 | Fixed in S2b-1. First-cookie failure with the explicit adapter shape gives canonical 503. | `p2-006-workbench-http.createConversationWorkbenchHttpServer/publicError` · S2b-1 ordinary Error with storage code/status at auth port |


## Directly exercised handlers

A temporary Node import hook matched source handlers to compiled handlers in syntax-tree order, checked their kinds, and marked catch or rejection-callback entry. The round-4 marked run passed 600 cases and entered all 24 tagged handlers, including the sibling drain. Round 3 passed 589 cases and entered its 23 tags. Two earlier receipt UPDATE coordinates were not handlers; search criteria validation (`workbench-search.mts:382`) had zero entries in that earlier run. The outer search catch ran. Other rows retain static dispositions.

| Handler location | Census tag | Branch and proving case |
| --- | --- | --- |
| `app/server/src/p2-003-realtime-event-log.mts:983:5` | `Append` | typed denial from the caller transaction |
| `app/server/src/p2-003-realtime-sse.mts:1237:7` | `SSE-auth` | handshake authentication failure |
| `app/server/src/p2-003-realtime-sse.mts:1276:7` | `SSE-auth` | scope authorization failure |
| `app/server/src/p2-003-realtime-sse.mts:1297:7` | `SSE-schema` | bad Last-Event-ID |
| `app/server/src/p2-003-realtime-sse.mts:1392:7` | `SSE-schema` | opening replay-window failure |
| `app/server/src/p2-004-communication-core.mts:552:39` | `Writer-EH` | legacy reply storage mapping |
| `app/server/src/p2-005-conversation-control.mts:384:7` | `Writer-R2-4` | authorizer denial with diagnostic cause |
| `app/server/src/p2-006-workbench-authorization.mts:98:110` | `Auth` | principal adapter catch |
| `app/server/src/p2-006-workbench-http.mts:205:9` | `Auth` | special host authentication catch |
| `app/server/src/p2-006-workbench-http.mts:226:7` | `Auth` | normal host authentication catch |
| `app/server/src/p2-006-workbench-http.mts:297:7` | `Writer-A1` | outer public error mapping |
| `app/server/src/p2-006-workbench-query.mts:98:5` | `Cursor` | legacy conversation cursor |
| `app/server/src/p2-006-workbench-query.mts:294:9` | `List` | typed, transient and unrelated list SQL errors |
| `app/server/src/p2-012-domain-contracts.mts:88:5` | `Cursor` | incident field validation |
| `app/server/src/p2-012-incident-command-service.mts:260:8` | `Writer-F` | incident command savepoint failure |
| `app/server/src/p2-016-domain-contracts.mts:71:3` | `Cursor` | civil cursor time |
| `app/server/src/p2-016-ticket-command-ledger.mts:24:10` | `Writer-A1` | named Promise rejection handler in command storage |
| `app/server/src/p2-016-ticket-command-ledger.mts:222:11` | `Writer-A1` | ticket command business savepoint |
| `app/server/src/p2-016-ticket-query.mts:318:9` | `Enrichment` | optional directory profile |
| `app/server/src/p2-016-ticket-query.mts:399:27` | `Read-drain` | one of two blocked PG18 permission queries is cancelled; the sibling returns its client before the first recovery query |
| `app/server/src/platform/transient-storage-failure.mts:168:7` | `Read` | required projection cancellation |
| `app/server/src/platform/transient-storage-failure.mts:181:5` | `Read` | recheck denial and recheck transient |
| `app/server/src/workbench-media-http.mts:72:5` | `Media` | adapter denial and raw timeout |
| `app/server/src/workbench-search.mts:388:4` | `Search` | outer search error mapper, including T41 principal rechecks |

SSE-auth, Auth and Search use the S2b-1 HTTP group. Writer tags refer to S2b-2 cases E/H, R2-4, A1 and F. Enrichment is S2b-3 case 1. Cursor and Read use the S2b-5 suites. Media, List and SSE-schema use the P2-006 host suite. Append uses the P2-003 event-log suite.

## Fixture role proof

On its own `ticket_card42b_s2b5_*` database and login, the compiled role CLI applied and independently checked statement/lock/idle-in-transaction defaults of `5s / 3s / 30s`. A fresh application pool login verified the role, database and all three values. The maintenance connection verified `0 / 30s / 30s`. [PG18 role proof](../../../../tests/card42b-s2b5-role-proof.integration.test.mts)

- Real `55P03` and `57014` during a command before COMMIT returned canonical 503, left zero receipts and preserved ticket version. The original UUID/body then committed once and replayed the same event and version.
- A blocked authorized READ yielded genuine `57014` and canonical 503. Real `25P03` removed the checked-out pooled client. The next ticket GET succeeded on a new backend.
- When COMMIT acknowledgement is lost, the operator checks the original receipt and retries with the original UUID and body. A durable commit replays its original IDs. Peter must authorize database, login role and window for every real apply or rollback. [S2b-2 cases E/H](../../../../tests/card42b-s2b2-receipt-writers.integration.test.mts) · [Operator runbook](../../../runbooks/human-workbench-runtime.md#postgresql-角色超时42b-s2a)

## Pre-existing failures and handoff

The reported-time item hook on main revoked after the single statement that returned both data and READ authority. The repaired test requires denial when revocation commits before the snapshot, 200 when it commits just after, and denial on the next GET. The delivery check still runs after its separate intermediate wait. [Reported-time integration](../../../../tests/workbench-reported-time.integration.test.mts) · [Ticket READ contract](../../../api/workbench/tickets.md)

P2-012 readiness used a drained projector with a schema fixture stopping at 032. Four required schema checks were false. Applying the existing fixture through 078 restored the original readiness, CSRF, permission, replay and SSE assertions. [P2-012 integration](../../../../tests/p2-012-workbench.integration.test.mjs)

The worktree planner selected 153 entries. The orchestrator owns the 43 selected browser entries, the additional P2-006 timezone browser test, and the four selected P2-015 suites (manual review, rule-first orchestration unit/integration, worker restart). The developer report records the full plan, commands, results and cleanup. Issue/Gate decisions and real database operations remain with their named owners.

## Orchestrator suites

<details>
<summary>44 browser tests and four P2-015 suites</summary>

```text
tests/card42b-s2b4-client-retry.browser.test.mts
tests/conversation-inbox.browser.test.mts
tests/p2-006-workbench-timezone-browser.test.mjs
tests/p2-015-manual-review.test.mjs
tests/p2-015-rule-first-orchestration.integration.test.mjs
tests/p2-015-rule-first-orchestration.test.mjs
tests/p2-015-worker-restart.integration.test.mjs
tests/pc-admin-card12-review.browser.test.mts
tests/pc-admin-card16.browser.test.mts
tests/pc-admin-card35c-states.browser.test.mts
tests/pc-admin-legacy-retirement.browser.test.mts
tests/t05-conversation-handling.browser.test.mjs
tests/t10-unknown-recovery.browser.test.mts
tests/t35-account-switch.browser.test.mts
tests/t35-late-read-denial.browser.test.mts
tests/t35-normal-long-material.browser.test.mts
tests/t35-normal-manual-visible.browser.test.mts
tests/t35-normal-web-visible.browser.test.mts
tests/t35-read-denial-scope.browser.test.mts
tests/t35-read-page-denial.browser.test.mts
tests/t35-session-unknown.browser.test.mts
tests/t35-session-visible.browser.test.mts
tests/t35-unknown-canonical.browser.test.mts
tests/t35-unknown-read.browser.test.mts
tests/t36-bound-reply-production.browser.test.mts
tests/t36-bound-service-failure.browser.test.mts
tests/t36-later-material.browser.test.mts
tests/t36-reply-purpose-isolation.browser.test.mts
tests/t36-supplement-production.browser.test.mts
tests/t36-team-and-recovery.browser.test.mts
tests/t41-search-pending-hint.browser.test.mts
tests/t41-search-production.browser.test.mts
tests/t41-search-refresh-and-long-pages.browser.test.mts
tests/wbint-t19-manual-self-handling-unknown.browser.test.mts
tests/wbint-t22-authority-stage.browser.test.mts
tests/wbint-t22-boundary.browser.test.mts
tests/wbint-t22-conversations.browser.test.mts
tests/wbint-t22-draft-coexist.browser.test.mts
tests/wbint-t22-draft-races.browser.test.mts
tests/wbint-t22-outcome.browser.test.mts
tests/wbint-t22-realtime-tracer.browser.test.mts
tests/wbint-t32-exception-authorization.browser.test.mts
tests/wbint-t35-visible-read.browser.test.mts
tests/wbint-t39-activity-boundaries.browser.test.mts
tests/wbint-t39-activity-lifecycle.browser.test.mts
tests/yxx-h5-flow.integration.test.mts
tests/yxx-ss-009-http-recovery.integration.test.mjs
tests/yxx-ss-010-runtime.integration.test.mjs
```

</details>

<details>
<summary>Census generator</summary>

```javascript census-generator
const fs = require('node:fs'), path = require('node:path'), {execFileSync} = require('node:child_process');
const ts = require(require.resolve('typescript', {paths: [process.cwd()]}));
const git = (...args) => execFileSync('git', args, {encoding:'utf8', maxBuffer:16*1024*1024});
const roots = ['app/server/src','app/server/scripts','app/pc-admin/src','shared'];
const rev = process.argv[2];
const paths = rev ? git('ls-tree','-r','--name-only',rev,'--',...roots) : git('ls-files','-co','--exclude-standard','--',...roots);
const files = paths.trimEnd().split('\n').filter(f => /\.(?:m[jt]s|tsx?)$/.test(f) && !f.endsWith('.d.ts') && (rev || fs.existsSync(f))).sort();
const edges = new Map(files.map(f => [f,new Set()])), rows = [];
const source = f => rev ? git('show',rev+':'+f) : fs.readFileSync(f,'utf8');
const note = fs.readFileSync('docs/db/evidence/v232-card42/42b-timeouts.md','utf8');
const tested = new Map([...note.matchAll(/^\| `(app\/server\/[^:]+:\d+:\d+)` \| `([\w-]+)` \|/gm)].map(m => [m[1],m[2]]));
const entries = {
  HTTP:'p2-006-workbench-http p2-006-workbench-query web01-workbench-http web01-workbench-query p2-016-workbench-http workbench-search-http workbench-search workbench-conversation-inbox workbench-media-http p2-016-reporter-http p2-016-reporter-timeline',
  Ticket:'p2-016-ticket-command-facade p2-016-ticket-query workbench-follow workbench-supplement-follow-up workbench-ticket-completion workbench-ticket-assignment',
  Admission:'workbench-manual-reports p2-016-manual-review-facade workbench-reporter-verification',
  Incident:'p2-012-workbench-http p2-012-workbench-assembly p2-012-incident-command-service p2-012-incident-query',
  SSE:'p2-003-realtime-sse p2-003-realtime-event-log',
  Worker:'p2-015-worker p2-004-communication-delivery-worker human-workbench-worker p2-g1-worker-loop p2-016-orchestration-adapters p2-015-safe-action-executor workbench-ticket-round-notifications workbench-follow-up-due workbench-web-report workbench-group-notification-sender',
  Runtime:'human-workbench-role p2-016-runtime p2-g1-runtime'
};
function owner(n,s) {
  const names=[];
  for(let p=n.parent;p;p=p.parent) if(ts.isFunctionLike(p)){
    const name=p.name || ((ts.isVariableDeclaration(p.parent)||ts.isPropertyAssignment(p.parent)) && p.parent.name);
    if(name) names.unshift(name.getText(s));
  }
  return names.join('.') || '<module>';
}
function disposition(f,fn,handler,prior,s) {
  const brief=n=>n.getText(s).replace(/\s+/g,' ').trim();
  const action=brief(handler);
  if(fn==='recheckFailure')return 'current denial propagates, transient recheck yields canonical 503';
  if(fn==='readBeforeTransient')return 'transient requires current READ, otherwise propagate original decision';
  if(fn==='withWorkbenchReadSession')return 'original Cookie check on an unhandled READ transient, preserve an already checked failure';
  if(fn.endsWith('.reporterContact')&&/current\s*=\s*null/.test(action)) return 'optional profile unavailable, keep historical view after final READ';
  if(fn.endsWith('.relatedConversations')&&action.includes('Promise.allSettled'))return 'wait for all sibling permission queries to settle and release; rethrow first failure before current READ';
  if(fn.endsWith('.search')&&action.includes('failP2016()'))return 'invalid search criteria -> 400';
  if(fn.endsWith('.search')&&action.includes('ACTION_FAILED'))return 'typed decision propagates, unexpected search failure -> 503';
  if(fn.endsWith('.listConversations')&&action.includes('storageFailed'))return 'typed decision or checked storage 503 propagates, other storage error -> 500';
  if(f.endsWith('/workbench-media-http.mts')&&action.includes('headersSent'))return 'after headers close stream; before headers preserve business denial or propagate storage transient to dispatcher Cookie check';
  if(fn.endsWith('.execute.operation')&&action.includes('isCommandStorageFailure'))return 'pre-commit storage failure escapes savepoint for rollback, business rejection uses receipt';
  if(fn==='appendRealtimeEvent'&&action.includes('RealtimeAppendDeadlock'))return 'preserve business decision, propagate transient append failure to transaction owner';
  if(/cursorTimestamp|decodeCursor|decodeConversationCursor/.test(fn)&&/CURSOR_INVALID|cursorInvalid/.test(action))return 'invalid cursor -> 400';
  const owner=f.includes('/scripts/')?'maintenance / readiness':f.startsWith('app/pc-admin/')?'PC':'server';
  const kinds=[[/ROLLBACK|destroyClient|release\(true\)/,'transaction cleanup'],[/propagateCommandTransientStorage/,'propagate in required read or command scope'],[/isTransientStorageFailure|isCommandStorageFailure/,'storage classification'],[/writeFallbackResponse/,'SSE fallback'],[/publicError\(|errorEnvelope\(/,'public error mapping'],[/JSON\.parse|decodeURIComponent|assertLocalDate/,'input or data validation']];
  const label=kinds.find(([re])=>re.test(action))?.[1] || (/JSON\.parse|decodeURIComponent/.test(prior)?'decode fallback':owner);
  if(action.length<=230)return label+' / '+action;
  const exits=new Set();
  function visit(n){
    if(ts.isReturnStatement(n)||ts.isThrowStatement(n))exits.add(brief(n));
    if(ts.isCallExpression(n)&&/^(?:fail\w*|invalid|reject|propagate\w*|writeFallbackResponse|publicError|json)$/.test(n.expression.getText(s)))exits.add(brief(n));
    if(n===handler||!ts.isFunctionLike(n))ts.forEachChild(n,visit);
  }
  visit(handler);
  return label+' / '+(exits.size?[...exits].map(t=>t.length>155?t.slice(0,152)+'...':t).join(' | '):action);
}
// Count the wider round-1 sweep without emitting those locations as census rows.
let locations=0;
function otherSite(n,s){
  if(ts.isThrowStatement(n))return true;
  if(ts.isCallExpression(n)){
    const call=n.expression.getText(s);
    if(call==='reject'||call==='Promise.reject')return true;
    if(/\.(on|once|prependListener|addEventListener)$/.test(call)&&['error','errorMessage','unhandledRejection','uncaughtException'].includes(n.arguments[0]?.text))return true;
    if(/\.query$/.test(call)&&/UPDATE\s+(?:incident\.command_receipt|pilot_ticket\.ticket_command_receipt)\s+SET\s+state='FAILED'/i.test(n.arguments[0]?.getText(s)||''))return true;
    if(/^(?:\w+\.)?(?:fail\w*|invalid|unavailable|writeErrorResponse|writeFallbackResponse|publicError|commandStorage|propagateCommandTransientStorage|mapFailure|errorEnvelope|handlePumpFailure|isTransientStorageFailure|isCommandStorageFailure)$/.test(call))return true;
    return /(?:^|\.)(?:json|writeJsonResponse|writeHead)$/.test(call)&&n.arguments.some(a=>/^(?:[45]\d\d|\w+\.status|p2012HttpStatus|status$)/.test(a.getText(s)));
  }
  if(ts.isObjectLiteralExpression(n))return n.properties.some(p=>ts.isPropertyAssignment(p)&&p.name.getText(s)==='ok'&&p.initializer.kind===ts.SyntaxKind.FalseKeyword);
  if(ts.isBinaryExpression(n))return n.operatorToken.kind===ts.SyntaxKind.EqualsToken&&/\.onerror$/.test(n.left.getText(s));
  if(ts.isFunctionLike(n)&&n.name&&n.body)return /error|failure|retryable|retryAfter|fromResponse|httpStatus|denial|rejection|classify/i.test(n.name.getText(s));
  return (ts.isIfStatement(n)||ts.isConditionalExpression(n))&&/\b(?:response|res|result)\.(?:ok|status)\b/.test((n.expression||n.condition).getText(s));
}
for(const f of files){
  const s=ts.createSourceFile(f,source(f),ts.ScriptTarget.Latest,true,f.endsWith('.tsx')?ts.ScriptKind.TSX:ts.ScriptKind.TS);
  function visit(n){
    let spec,handler,prior='';
    if((ts.isImportDeclaration(n)||ts.isExportDeclaration(n))&&!n.isTypeOnly&&!n.importClause?.isTypeOnly)spec=n.moduleSpecifier?.text;
    if(ts.isCallExpression(n)&&n.expression.kind===ts.SyntaxKind.ImportKeyword)spec=n.arguments[0]?.text;
    if(spec?.startsWith('.')){
      const base=path.join(path.dirname(f),spec);
      const target=[base,base.replace(/\.mjs$/,'.mts'),base.replace(/\.js$/,'.ts'),base.replace(/\.js$/,'.tsx'),...['.ts','.tsx','.mts','.mjs','/index.ts','/index.tsx'].map(ext=>base+ext)].find(t=>edges.has(t));
      if(target)edges.get(f).add(target);
    }
    if(ts.isCatchClause(n)){handler=n.block;prior=n.parent.tryBlock.getText(s);}
    if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)){
      if(n.expression.name.text==='catch')handler=n.arguments[0];
      if(n.expression.name.text==='then'&&n.arguments.length>1)handler=n.arguments[1];
    }
    if(handler||otherSite(n,s))locations++;
    if(handler){
      const at=s.getLineAndCharacterOfPosition(n.getStart(s)),fn=owner(n,s);
      const key=f+':'+(at.line+1)+':'+(at.character+1);
      rows.push({f,fn,line:at.line+1,key,action:disposition(f,fn,handler,prior,s)});
    }
    ts.forEachChild(n,visit);
  }
  visit(s);
}
const reached={};
for(const [family,modules] of Object.entries(entries)){
  const seen=new Set(),seeds=new Set(modules.split(' '));
  function trace(f){if(!seen.has(f)){seen.add(f);for(const dep of edges.get(f))trace(dep);}}
  for(const f of files)if(f.startsWith('app/server/')&&seeds.has(path.parse(f).name))trace(f);
  reached[family]=seen;
}
if(!rev)for(const k of tested.keys())if(!rows.some(r=>r.key===k))throw Error('Missing branch '+k);
console.error('modules',files.length,'locations',locations,'server',rows.filter(r=>r.f.startsWith('app/server/')).length,'PC',rows.filter(r=>r.f.startsWith('app/pc-admin/')).length,'shared',rows.filter(r=>r.f.startsWith('shared/')).length);
console.log('file\tfunction\tline\tcaller family\tdisposition\texercised tag');
for(const r of rows){
  const standalone=r.f.includes('/scripts/')?'Maintenance / CLI':/wecom|yxx-|p2-g[12]/.test(r.f)?'Gateway / integration':'Standalone server';
  const pc=/\/(api|contracts)\/|(?:-client|\/client|undo-actions)\./.test(r.f)?'PC transport':'PC feature';
  const family=r.f.startsWith('app/pc-admin/')?pc:Object.keys(reached).filter(k=>reached[k].has(r.f)).join(',')||standalone;
  console.log([r.f,r.fn,r.line,family,r.action,(!rev&&tested.get(r.key))||'static'].join('\t'));
}
```

</details>
