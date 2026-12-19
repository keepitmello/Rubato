# Which model handles a job?

Name the job when you ask for a model change. “Use a lighter model for browser tasks” and “Start new chats with a lighter model” change different things.

- The server's default model applies to new conversations. A model can have its own default thinking level. Choosing a different level in the chat changes just that conversation.
- A companion has its own selection. Ask to switch that companion by name.
- Team members and subagents can draw from groups of models. The ego browser and desktop workers share main and light choices. Aside uses its own task models.
- Titles and Dream have separate settings. Dream can try the next model in its list after a failure.

If a model is missing, check the provider's connection and enabled state. Then check the list for that role. It can borrow another role’s list or exclude particular models. A rule can also require approval. When quota matters, check remaining usage across eligible models. The order of a worker pool doesn't set a fallback order.
