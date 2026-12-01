# Fork extension: KakaoTalk read receipts

With the matching Windows Nichirin fork, Saya fetches authenticated
`/api/read-state` after the room catalog loads and opts in to
`/api/stream?readState=1`. The existing cross-tab SSE coordinator carries the
small `read_state` invalidation; a fresh snapshot supplies the room's
current active participants and their last persisted read watermarks.
A 15-second fallback refresh repairs missed notifications and reconnect gaps.

Message IDs stay decimal strings and are compared exactly. The sender is
excluded. A positive count is shown by the message; zero, unsupported
cores, null watermarks, and incomplete membership hide it. Counts are
based on **current membership**, not historical membership; the local
KakaoTalk DB may lag the server. The sidebar uses the same snapshot's
desktop unread counters and never optimistically marks a room read.

No client window is opened by this feature, no KakaoTalk protocol is added,
and no actual mark-read action is implemented. macOS and unmodified cores
continue using the existing pinned contract; this is an optional fork
extension decoded separately. The proxy still owns the core token.
