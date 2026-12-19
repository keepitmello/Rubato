# Why a scheduled task skipped a run

Ask for the task's run history around the missing time. If the task ran and failed, read that run's error. If it was skipped, the reason tells you what to change.

- **Asleep or scheduler offline:** Rubato skips times more than five minutes late. It won't replay the backlog when the computer wakes. Check the scheduler and use Run now if you still need the result.
- **Overlap:** the previous run or its condition check was still active. Inspect that work before starting another copy.
- **Condition:** a check can fail, return no match or produce the same result as before. Testing the condition executes its command without starting the task's conversation. Review that command first.

A one-time schedule switches off after its time passes, even if Rubato skipped it. For a new time, choose a future date and confirm the next run.
