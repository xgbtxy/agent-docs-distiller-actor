import { Actor, log } from 'apify';
import { runActor } from './actor.js';
import { ssrfViolationDns } from './ssrf.js';

await Actor.init();

try {
  const input = await Actor.getInput();
  if (!input) {
    throw new Error('Actor input is missing. Provide { "urls": ["https://..."] }.');
  }
  const { summary } = await runActor(input, { guard: ssrfViolationDns });
  log.info('Distillation run completed', summary);
} finally {
  await Actor.exit();
}
