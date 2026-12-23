// Detached from the settings request. Resolve the registered home again in the child;
// a request never supplies a folder, a command or a model. The normal runners own the
// home lock, transcript/worker isolation, publication guards and health records.
import path from 'node:path';
import { childEnv } from '../../../../packages/rubato-runtime/src/dream/child-env.ts';
import { launchProductModel } from '../../../../packages/model-core/src/product-model-catalog.mjs';
import { readSettings } from '../../../companion/companion.mjs';
import { companionEnv } from '../../../companion/registry.mjs';
import { runCompanionDream } from '../../../companion/dream/dream.mjs';
import { runDocsDream } from '../../../companion/dream/docs.mjs';
import { liveDreamSearch, resolveModels } from '../../../companion/dream/service.mjs';
import { stockEngineLaunch } from '../stats/stories.mjs';

const [kind, id, home] = process.argv.slice(2);
const env = companionEnv(id, process.env);
if (env.RUBATO_COMPANION_HOME !== home || !['companion', 'docs'].includes(kind)) throw new Error('Companion registration changed.');
const settings = readSettings(env);
const { reindex, search } = liveDreamSearch(env);
let engine;
const launch = () => engine ??= stockEngineLaunch(path.resolve(import.meta.dirname, '../../../..'), env);
const common = { env, models: await resolveModels(env), manual: true, childEnv, launchModel: launchProductModel, launch, reindex };
const { startedAt, status, reason } = kind === 'docs'
  ? await runDocsDream({ ...common, settings })
  : await runCompanionDream({ ...common, search });
process.stdout.write(JSON.stringify({ runs: [{ startedAt, status, reason }] }));
