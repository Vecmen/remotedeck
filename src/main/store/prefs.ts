import { JsonFile } from './jsonFile'
import { PREFS_FILE, defaultScreenshotDir } from './paths'
import type { Preferences } from '@shared/types'

function defaults(): Preferences {
  return {
    theme: 'dark',
    screenshotDir: defaultScreenshotDir(),
    confirmOverwrite: true,
    defaultSshUsername: '',
    defaultPrivateKeyPath: '',
    autoProbeDisplays: true,
    maxConcurrentTransfers: 2,
    sidebarWidth: 280
  }
}

const file = new JsonFile<Preferences>(
  PREFS_FILE,
  defaults,
  (raw) => ({ ...defaults(), ...(raw as Partial<Preferences>) })
)

export const prefsStore = {
  get(): Preferences {
    return file.read()
  },
  set(patch: Partial<Preferences>): Preferences {
    return file.update((current) => ({ ...current, ...patch }))
  }
}
