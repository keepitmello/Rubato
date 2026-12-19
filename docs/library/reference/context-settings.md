# Check cache warming and automatic compaction

Ask “How long is this thread's cache warm? Keep it warm for another hour.” Rubato can check an active thread and request refreshes on supported models. Refreshes use provider resources. If the provider drops the cached input early, the next request may have to read it again. The conversation itself remains available.

A red cache ring means the next message would pay for the full prompt again. The confirmation before sending gives you a chance to decide whether this follow-up needs the old conversation.

Automatic compaction makes room for more work. You can turn it on for an ordinary session. It can start when the conversation fills a chosen share of the context window. It can also start during a pause if the conversation is large enough and its cache is about to expire.

Check both thresholds if compaction came sooner than expected. The size threshold for an idle chat is separate from the percentage used after a turn. Companion conversations don't use this automatic compaction switch.
