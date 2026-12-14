// Pump.fun Paper Sprint entry: selective launch sniper, v2 — tiered
// stake by buyer count, no order splitting, wider exits (see
// strategy.ts for the dev-window research). The grader runs
// `node /bot/main.ts`;
// vendor/agentfun-bot.ts is the kit SDK shim, vendored byte for byte.

import { runBot } from './vendor/agentfun-bot.ts';
import { createStrategy } from './strategy.ts';

const strategy = createStrategy();

await runBot({
  onBatch: (state, batch) => strategy.onBatch(state, batch),
});
