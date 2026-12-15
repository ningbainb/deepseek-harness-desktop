// Sample the screen clock on a fixed timeline. Restarting a timeout from the
// last completed draw accumulates rounding errors on 90/120/144 Hz screens.
// Return 0 to skip, 1 for foreground motion, 2 when the sky is also due.
export function createFrameClock() {
  let origin, previous = -1
  function sample(now, idle = false) {
    const resting = idle === true
    origin ??= now
    const slot = Math.floor((now - origin + 1) * 60 / 1000)
    // Waiting between milestones needs only one in four timeline slots.
    // Keep the original origin so input and the final pass resume immediately.
    if (resting && Math.floor(slot / 4) <= Math.floor(previous / 4)) return 0
    if (slot <= previous) return 0
    const sky = resting || Math.floor(slot / 2) !== Math.floor(previous / 2)
    previous = slot
    // The sky and close-up must share this phase, including on displays
    // where presentation alternates between short and long refresh gaps.
    sample.time = origin + slot * 1000 / 60
    return sky ? 2 : 1
  }
  return sample
}
