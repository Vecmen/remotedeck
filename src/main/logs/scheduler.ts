import { prefsStore } from '../store/prefs'
import { logCollector } from './collector'
import { dayFolder } from './sources'

/**
 * Daily log collection, best effort.
 *
 * This is a timer inside the app, not a Windows scheduled task, which has a
 * consequence worth being honest about: collection only happens while
 * RemoteDeck is running. The app catches up instead of pretending otherwise --
 * on launch, and once an hour after that, it asks whether today has been
 * collected yet and runs if not. A machine the app is opened on once a week
 * gets one collection a week, not seven.
 *
 * The first check is delayed rather than run at launch, because the moment the
 * window appears is when the user is least interested in several SSH sessions
 * competing with whatever they opened the app to do.
 */

/** Delay before the first check after launch. */
const FIRST_CHECK_MS = 120_000

/** How often to re-check whether the day has rolled over. */
const CHECK_INTERVAL_MS = 60 * 60 * 1000

let firstTimer: ReturnType<typeof setTimeout> | null = null
let interval: ReturnType<typeof setInterval> | null = null

function dueToday(): boolean {
  if (!prefsStore.get().logCollectionEnabled) return false
  if (logCollector.isRunning()) return false

  const today = dayFolder(new Date())
  // A manual run counts: the user asked for today's logs and got them, so the
  // scheduler has nothing left to do today.
  return !logCollector.history().some((run) => run.day === today)
}

async function checkNow(): Promise<void> {
  if (!dueToday()) return
  try {
    await logCollector.collectAll('scheduled')
  } catch {
    // A failed run is already recorded per host; the next check will try again.
  }
}

export function startLogScheduler(): void {
  stopLogScheduler()
  firstTimer = setTimeout(() => {
    void checkNow()
  }, FIRST_CHECK_MS)
  interval = setInterval(() => {
    void checkNow()
  }, CHECK_INTERVAL_MS)
}

export function stopLogScheduler(): void {
  if (firstTimer !== null) {
    clearTimeout(firstTimer)
    firstTimer = null
  }
  if (interval !== null) {
    clearInterval(interval)
    interval = null
  }
}
