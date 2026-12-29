# Run a project on another computer

Choose the computer before sending the first message in a new thread. That machine reads the files and runs the commands. Existing conversations stay where they started.

Try “Link this project to its folder on my Windows computer. Use it for new conversations.” Rubato can list connected machines, projects and folders. Matching Git remotes can group checkouts in the sidebar without sharing files or memory. Linking a Git project sets the default for new conversations and shares project and personal memory. File sync stays off unless you request it.

For a small project, ask “Sync the files in these two linked folders.” Linking two non-Git folders or moving a project turns on two-way file sync by default. Ask your agent to pause or resume file sync without changing the default computer or disconnecting memory. With `peer_work_location`, use `syncFiles` on `link`, or `pause_sync` and `resume_sync` with the source project. `sync` runs immediately. On matching Git checkouts that aren't linked, it copies files just once and leaves memory separate.

Keep a Rubato window connected to both machines for shared memory. If the link drops, reconnect it to resume using the original store. Check model sign-in separately on each machine. For WSL, use the same distribution, Linux user and Linux folder path as the running server.

For a single job, ask to delegate it to the other computer instead. Include the folder, task and expected result. The remote agent starts without this chat's history. You can check its progress or send a follow-up there.
