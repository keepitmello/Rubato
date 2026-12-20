# Choose instructions for a new conversation or subagent

For just one new conversation, register a Markdown or text file and choose it before the first message. Use the prompt picker at the bottom of the model menu. Check the badge on the thread after sending. The selected file supplies the whole system prompt for that conversation. Rubato reads it again at each new context window or completed compaction. If the file is unavailable or no longer registered, the conversation keeps its last working prompt. Removing it from the picker leaves the original file on disk.

For instructions you want across projects, ask to review your user instructions in `AGENTS.md`. A custom lead prompt goes further: it replaces the built-in lead prompt. Ask to restore the default if you want Rubato's own lead instructions again. In an open conversation, these instructions, project files and the skill list refresh at the next context window or completed compaction.

For repeat assignments, save a named subagent preset instead. For example, a “proofreader” preset can specify instructions, model and tools. Save it for this project if its terminology belongs here. If the wrong preset appears, check both project and user settings.
