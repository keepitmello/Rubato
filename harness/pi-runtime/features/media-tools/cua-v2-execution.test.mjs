import test from "node:test";
import assert from "node:assert/strict";
import { createExecution } from "./src/research/cua-v2/execution.mjs";

test("one recovery effort per obstacle and no epoch escape from delivery uncertainty", () => {
	const budget = createExecution();
	budget.turn({totalTokens:25000});
	assert.equal(budget.resetAtCheckpoint({verified:true,unresolved:true}),false);
	assert.equal(budget.step({difficult:true}),"high");
	assert.equal(budget.step({difficult:true}),"low");
	assert.equal(budget.resetAtCheckpoint({verified:true,unresolved:false}),true);
	assert.throws(() => budget.step({difficult:true}),/stalled/);
	assert.throws(() => budget.turn({cost:{total:3}}),/budget/);
});
test("route and turn limits are independent", () => {
	const budget = createExecution();
	budget.step({route:"ax",progress:true});
	budget.step({route:"regions"});
	assert.throws(() => budget.step({route:"zoom"}),/routes/);
	for(let i=0;i<24;i++) budget.turn();
	assert.throws(() => budget.turn(),/budget/);
});

test("context rotation never resets cumulative costs or cached tokens", () => {
	const job = createExecution();
	for (let i = 0; i < 8; i++) {
		job.turn({ cacheRead: 20000, input: 5000 });
		job.resetAtCheckpoint({ verified: true, unresolved: false });
	}
	assert.equal(job.totals.processed, 200000);
	assert.throws(() => job.turn({ output: 1 }), /budget/);
	const cost = createExecution();
	cost.turn({ totalTokens: 25000, cost: { total: 1.8 } });
	cost.resetAtCheckpoint({ verified: true });
	assert.throws(() => cost.turn({ cost: { total: .21 } }), /budget/);
	assert.throws(() => createExecution().turn({ totalTokens: 32001 }), /budget/);
});
