# Card 42B S2b-4 · PC storage retry and per-login reference

The PC checks the media type before the first parameter, trimming whitespace and ignoring case. It accepts exactly `application/json`, including `Application/JSON; charset=UTF-8`. Other media types, including `application/jsonp`, follow the existing transport rules. Storage retry requires HTTP 503 with exactly `{"error":{"code":"WORKBENCH_STORAGE_FAILED","retryable":true}}`. A command throws `RetryableStorageOutcome`, a subclass of `UnknownCommandOutcome`. The presenter keeps its pending operation, draft and existing recovery controls. An acknowledgement can be lost after commit. Receipt lookup reads the original operation, and explicit resubmission uses the original body and UUID. The shared helper supplies the one visible retry message. Foreground reads map the same envelope to 「服务暂时繁忙，请稍后重试。」. The transport publishes no notification. [Client](../../../../app/pc-admin/src/api/client.ts) · [Bootstrap and PC contract](../../../api/workbench/tickets.md) · [Server classifier](42b-s2b-1-classifier.md) · [Receipt writers](42b-s2b-2-receipt-writers.md)

## Command senders

Each row names a changed presenter under `app/pc-admin/src/features/`. All 29 can receive the canonical response, including from authentication before dispatch. Each calls `unknownCommandMessage` in the existing outcome branch. A button shown only with a capability or after an UNKNOWN receipt retains that condition. [HTTP dispatch](../../../../app/server/src/p2-006-workbench-http.mts) · [Feedback component](../../../../app/pc-admin/src/app/ToastFeedback.tsx)

| Presenter | Operation / transport | Existing action after an unknown result |
| --- | --- | --- |
| ticket-completion/TicketCompletion | completeTicket | 重新提交 pending completion, or 核对结果 for a recovered receipt |
| ticket-notes/TicketNotes | addInternalNote | 重新提交 pending note |
| ticket-handling/TicketSelfHandling | selfHandle | 重新提交 original claim |
| ticket-handling/TicketConversationHandling | handleConversations | The first UNKNOWN keeps the selection for 重新提交. With draft recovery enabled, a canonical 503 on replay clears the selection and sensitive draft. Once cleanup settles, one 稍后重试 message points to 核对结果 for the original UUID. With recovery disabled, the existing in-memory replay remains available. |
| ticket-assignment/TicketAssignment | assignTicket | 核对结果 or 重新提交, according to recovery capability |
| ticket-takeover/TicketTakeover | takeoverTicket | 核对结果 or 重新提交, according to recovery capability |
| ticket-takeover-completion/TicketTakeoverCompletion | takeoverCompletionTicket | 核对结果 when enabled, keep page when disabled |
| ticket-return-to-dispatch/TicketReturnToDispatch | returnTicket | 核对结果 |
| ticket-unassign/TicketUnassign | unassignTicket | 核对结果 |
| ticket-waiting/TicketWaitingActions | waitingAction | Look up the original operation |
| ticket-waiting/ClosureActions | closeTicket / restoreClosedTicket, closureApi.closeIntake / restoreIntake | Look up the matching Ticket or Intake operation. A pre-submit bootstrap 503 appears once in the reopened close dialog. Overlapping dialogs follow the accepted behavior below. |
| ticket-reopen/TicketReopen | reopenTicket | Read the original receipt |
| follow-up/SharedFollowUp | Set or cancel shared follow-up | Read the original receipt |
| item-follow/ItemFollow | follow or unfollow | In details, use 核对结果. The board toast first directs the operator to open the item. Explicit replay uses the original UUID when available. |
| supplement-follow-up/SupplementFollowUp | recordSupplementDisposition | Check the original disposition |
| conversations/ConversationComposer | conversations.send (reply or internal note) | A failed replay preflight keeps the text, original UUID and receipt controls. A network rejection retains the 网络中断 and 不要重复提交 guidance. A canonical 503 on the preflight or receipt GET shows one 稍后重试 message and keeps 核对结果 available. |
| conversations/ConversationControl | Conversation handoff, takeover, transfer or release | 重新提交 original control |
| manual-report/ManualReportForm | submitManualReport | Check the original admission |
| manual-report/ManualSelfHandlingForm | manualSelfHandlingApi.submit | Check the original admission and start |
| manual-review/ReviewWorkspace | reviewApi.resolve | 核对结果 |
| manual-review/ReviewStartControls | reviewStartApi.perform | Check the original resolve-and-start |
| incident-candidates/CandidateDecisionForm | candidateApi.perform | 核对结果 |
| incident-candidates/IncidentFollowup | incidentApi.perform (lifecycle, report, subscription) | 核对结果, including a failed preflight read before replay |
| incident-candidates/IncidentOwnerTransfer | ownerTransferApi.perform | 核对结果, then 重新提交 after an UNKNOWN receipt |
| incident-candidates/IncidentInternalNotes | internalNoteApi.perform | 核对结果 |
| incident-candidates/IncidentPublicProgress | publicProgressApi.perform | 核对结果 |
| incident-candidates/IncidentDeliveryControls | incidentDeliveryApi.perform (retry or reconcile) | 核对结果 |
| source-groups/GroupNameEditor | saveGroupName | 重新提交 original rename |
| web-report/WebReportSection | webReportApi.publish | Check the original member-facing update |

The eleven feature-owned POST transports are `closure/client`, `conversations/client`, `incident-candidates/client` (candidate and Incident), its four siblings `owner-transfer-client`, `internal-note-client`, `public-progress-client`, `delivery-control-client`, `manual-report/self-handling-client`, `manual-review/client`, `manual-review/start-client`, and `web-report/client`. Each classifies after reading the JSON response and preserves its own authorization, durable refusal and generic error handling. Shared Ticket commands, claim replays, follows, supplement dispositions, manual reports and group renames use the shared API module.

| Other site | Treatment and reason |
| --- | --- |
| optimistic/undo-actions.ts | Covered. executeClaimUndo, executeCloseUndo and executeFollowUndo send commands through the same transports. Each selects the shared retry copy in its existing action toast and retains 查看. |
| BoardActions / board intents | Delegate the write to the audited controllers. Their preparatory GETs and navigation retain their own handling. |
| attachments/client, web-report media, people profile, search (including POST search) | Reads. The response goes through the read error mapper. No pending command or UUID is created. |
| personal-read advance, conversation cursor advance, activity heartbeat/release | Background housekeeping in the existing observers. No new retry message or command replay is registered. |
| Realtime reconnect, polling, workbench prefetch | Existing background reads and connection/revalidation state. The classifier has no event or toast side effect. |
| Logout | Separate session endpoint with its own confirmation and revocation flow. |

## Bootstrap

`deriveLoginRef` hashes the stored WeCom session UUID under a versioned domain. It requires a valid UUID in a production COOKIE context and rejects a missing or malformed one with `401 WORKBENCH_UNAUTHENTICATED`. The loopback-only G1 test adapter identifies its sessionless contexts explicitly. Several existing readers select their persisted-session authority checks when `session_id` is present, so that adapter continues to omit it and bootstrap returns null. BEARER also returns null. The schema and decoded PC Principal require the field. The draft store remains at v2. [WeCom sessions](../../../../app/server/src/p2-016-workbench-wecom-auth.mts) · [Bootstrap](../../../../app/server/src/p2-016-workbench-http.mts) · [Loopback adapter](../../../../app/server/src/p2-g1-test-authentication.mts)

## Verification

- [Client unit suite](../../../../tests/card42b-s2b4-client-retry.test.mts) exercises the shared and feature-owned commands, foreground reads, mixed-case JSON, JSONP, near-miss envelopes, presentation choices and bootstrap decoding.
- [PG18 integration](../../../../tests/card42b-s2b4-bootstrap-login-ref.integration.test.mts) exercises two WeCom login callbacks for one employee, repeated reads, the stored UUID association, credential substitution, fail-closed COOKIE contexts, and BEARER and loopback nulls.
- [Browser suite](../../../../tests/card42b-s2b4-client-retry.browser.test.mts) covers completion, owner transfer, combined claim replay, reply receipt and replay preflight, closure preflight and board follow. Owner transfer checks the successful receipt GET for the first POST’s UUID before replay. Chrome execution belongs to the orchestrator.

The independent review built the 57-file candidate including the two typed PC fixtures with `login_ref: null`. Round 3 also updates the Undo client stub, the T22 bootstrap context and both COOKIE cases in the web01 draft contract. The resulting 60-file candidate passed typecheck, application build, the post-build types gate, artifact verification, diff and agent-documentation checks. The client suite passed 6/6 twice and the real-login PG18 suite passed 1/1 twice. The nine database-free PC suites passed 160/160, the three corrected fixture suites passed 21/21, P2-016 auth and HTTP passed 14/14, and S2b-1/2/3 passed 39/39. All directed runs had zero skips. The six browser scenarios are assigned to the orchestrator.

## Accepted risks

- **Review r2 #2 · Overlapping closure dialogs.** If closure A receives a bootstrap 503 while closure B is open, B stays visible. A retains its note and shows its retry message when the operator closes B.
- **Review r1 #5 · Browser fixture databases.** The standard browser fixtures can allocate `p2_015_*` databases. The orchestrator runs these suites in its isolated browser environment.
