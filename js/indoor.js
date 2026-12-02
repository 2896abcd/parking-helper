/** A fix worse than this, or no fix at all, is treated as indoor or weak GPS. */
export const WEAK_ACCURACY_M = 40;

export function isWeakFix(accuracy) {
  if (accuracy == null || accuracy === '') return true;
  const meters = Number(accuracy);
  if (!Number.isFinite(meters) || meters < 0) return true;
  return meters > WEAK_ACCURACY_M;
}
