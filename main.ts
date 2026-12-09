// Entrypoint for the flat-crowd paper bot. The vendored shim owns the wire
// protocol; all trading decisions live in strategy.ts.
// Revision note: calm repetition matters more than chasing every flicker.

import { runBot } from './vendor/makefun-bot.ts';
import { FlatCrowd } from './strategy.ts';

const bot = new FlatCrowd();

await runBot({
  onBatch: (state, batch) => bot.onBatch(state, batch),
});
