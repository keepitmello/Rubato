# Keep working toward a goal or repeat a check

A goal keeps the same conversation working toward a result. A loop repeats a prompt. Choose a scheduled task instead if the check needs to survive the end of the session.

In a conversation with slash commands, try `/goal Get the import tests passing and show me the results`. Rubato can start another turn until the agent finishes or reports a blocker. Three automatic turns in a row without using a tool also count as blocked. Check the last reply for the missing input. Use `/goal pause` to pause, `/goal resume` to continue and `/goal clear` to remove the goal.

For a short watch, try `/loop 5m check the build`. Use `/loop status` to see active loops. Pause, resume or stop a specific loop by its ID. The loop timer ends when the session shuts down.
