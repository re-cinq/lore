import type { Pool } from "pg";
import type { UtopiaEnv } from "@re-cinq/lore-shared/utopia/utopia-client.js";
import { warnAboutUnrestrictedBases } from "../work/utopia/setup/base-visibility.js";
import {
  openPushKeys,
  pushKeyCipherKey,
  pushKeysKeptPlain,
  sealPushKeys,
  startSealingNewPushKeys,
} from "../outbound/utopia/push-keys.js";

/** The longest wait Node's timers take, in seconds; a longer one would fire at once. */
const MAX_DELAY_SECONDS = 2_147_483_647 / 1000;

/** Longer than a one-replica rolling update's overlap (the old pod's 55-second termination grace plus the new pod's readiness), so the pod this one replaces has stopped reading keys before they change. A slower rollout needs a larger LORE_UTOPIA_SEAL_DELAY_SECONDS, sized by the rule in specs/utopia-graph-mirror FR18.2c and the install guide. */
const DEFAULT_PUSH_KEY_DELAY_SECONDS = 120;

/** Never rejects, so lore-api starts it without awaiting it: a slow or absent Utopia never holds the start (specs/utopia-graph-mirror FR5.9). */
export function checkUtopiaBasesAtBoot(
  pool: Pool,
  env: UtopiaEnv = process.env,
): Promise<void> {
  return warnAboutUnrestrictedBases(pool, env);
}

/** Seconds lore-api waits after it listens before it changes stored push keys: LORE_UTOPIA_SEAL_DELAY_SECONDS, from 0 to the longest timer Node takes, else 120. */
export function pushKeyDelaySeconds(env: NodeJS.ProcessEnv): number {
  const raw = env.LORE_UTOPIA_SEAL_DELAY_SECONDS?.trim();
  const seconds = raw ? Number(raw) : Number.NaN;

  return seconds >= 0 && seconds <= MAX_DELAY_SECONDS
    ? seconds
    : DEFAULT_PUSH_KEY_DELAY_SECONDS;
}

/** Started without awaiting once lore-api listens. After the delay new writes are sealed and it seals the push keys still stored in plain text, those written meanwhile included, or with LORE_UTOPIA_PUSH_KEYS_PLAIN opens the sealed ones back (specs/utopia-graph-mirror FR18.2c, FR18.2d). A deployment without a token encryption key changes nothing. Never rejects: a failure is logged, every key keeps reading, and the next boot tries again. */
export async function settleUtopiaPushKeysAtBoot(
  pool: Pool,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const cipherKey = pushKeyCipherKey(env);

  if (!cipherKey) {
    return;
  }
  await delay(pushKeyDelaySeconds(env) * 1000);

  try {
    console.error(await settlePushKeys(pool, cipherKey, env));
  } catch (err) {
    console.error(
      "[utopia] changing the stored push keys failed, the next boot tries again:",
      err,
    );
  }
}

async function settlePushKeys(
  pool: Pool,
  cipherKey: string,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  if (pushKeysKeptPlain(env)) {
    const opened = await openPushKeys(pool, cipherKey);

    return `[utopia] opened ${opened} stored push keys back to plain text`;
  }
  startSealingNewPushKeys();
  const sealed = await sealPushKeys(pool, cipherKey);

  return `[utopia] sealed ${sealed} stored push keys at rest`;
}

/** A timer that never keeps the process alive, so a shutdown inside the delay is not held. */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms).unref();
  });
}
