// One per desktop job. Neither a new provider nor a new Pi context gets a new budget.
export function createExecution() {
	let turns = 0, cost = 0, tokens = 0, stalled = 0, usedHigh = false, epochs = 0;
	const routes = new Set();
	return {
		turn(usage = {}) {
			cost += usage.cost?.total ?? 0;
			tokens = usage.totalTokens ?? ((usage.input ?? 0) + (usage.output ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0));
			if (++turns > 24 || cost > 2 || tokens > 32000) throw new Error("Desktop inference budget exceeded");
		},
		step({ progress, route, difficult }) {
			if (progress) { stalled = 0; usedHigh = false; routes.clear(); }
			else if (++stalled >= 3) throw new Error("Desktop progress stalled");
			if (route) routes.add(route);
			if (routes.size > 2) throw new Error("Recovery routes exhausted");
			if (difficult && !usedHigh) { usedHigh = true; return "high"; }
			return "low";
		},
		resetAtCheckpoint({ verified, unresolved }) {
			if (!verified || unresolved || tokens < 24576 || epochs >= 2) return false;
			epochs++;
			tokens = 0;
			return true;
		},
	};
}
