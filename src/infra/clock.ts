/**
 * 時計。
 *
 * ドメインが Date.now() を直接呼ばないようにするための実装。
 * テストでは固定値を返す実装に差し替える。
 */

import type { Clock } from "../domain/ports.ts";

export const systemClock: Clock = {
  now: () => new Date(),
};

/** テスト用。時刻を固定する。 */
export function fixedClock(at: Date): Clock {
  return { now: () => at };
}
