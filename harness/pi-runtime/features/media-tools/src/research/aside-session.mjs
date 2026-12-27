// Both mirroring and cancellation must identify the same CLI invocation, even
// when `aside exec --json` prints no session id until it exits.
export const activeAside = new Set(["running", "working", "queued", "starting", "waiting", "streaming", "in_progress"]);
const terminalAside = new Set(["idle", "aborted", "interrupted", "errored", "stopped", "failed", "cancelled", "canceled", "completed"]);

export async function inspectOwnedAside(job, query, id) {
	if (!job || job.asideTitle !== `Rubato-${job.id}`) return null;
	if (!id) {
		const { sessions } = await query("list", job);
		const matches = sessions.filter(row => row.title === job.asideTitle);
		if (matches.length !== 1) return null;
		id = matches[0].id;
	}
	if (typeof id !== "string" || !/^\w[\w-]{7,79}$/.test(id) || (job.sessionId && job.sessionId !== id)) return null;
	const { session } = await query("inspect", job, id);
	if (session?.id !== id || session.title !== job.asideTitle
		|| (job.asideProfile && session.browserBinding?.profileId !== job.asideProfile)) return null;
	return session;
}

export async function stopOwnedAside(job, query, id) {
	const session = await inspectOwnedAside(job, query, id);
	if (!session) throw new Error("Cannot identify Aside session.");
	let final = session;
	if (activeAside.has(session.status)) {
		const receipt = await query("stop", job, session.id);
		if (receipt.error || receipt.session?.id !== session.id) throw new Error("Invalid Aside stop receipt.");
		final = receipt.session.status ? receipt.session : (await query("inspect", job, session.id)).session;
	}
	if (final?.id !== session.id || !terminalAside.has(final.status)) throw new Error("Aside shutdown was not confirmed.");
}
