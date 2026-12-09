/**
 * Primes electron-builder's winCodeSign cache on Windows machines that lack the
 * privilege to create symbolic links.
 *
 * electron-builder downloads winCodeSign-<version>.7z and extracts the whole
 * archive before building an NSIS installer. That archive carries a macOS
 * OpenSSL tree containing two symlinks (darwin/10.12/lib/libcrypto.dylib and
 * libssl.dylib). Creating a symlink on Windows needs SeCreateSymbolicLinkPrivilege,
 * which an ordinary account only holds with Developer Mode enabled. Without it
 * 7-Zip exits with status 2, electron-builder treats that as fatal, retries
 * three times and gives up — so the installer never gets built, even though the
 * only unusable files are macOS libraries that Windows never reads.
 *
 * This script extracts the same archive into the same cache directory while
 * skipping the darwin tree, so electron-builder finds a populated cache and
 * never runs the extraction that fails. It changes nothing outside the build
 * cache and requires no elevation.
 *
 * Safe to run repeatedly: it exits early when the cache is already good.
 *
 * Run with: npm run precache
 */
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join } from 'path'

/**
 * Pinned to match what electron-builder 25 requests. If a future version asks
 * for a different one it will simply download that itself, and either succeed
 * (no symlinks in the new archive) or fail with the error quoted above — at
 * which point bump this constant.
 */
const VERSION = '2.6.0'
const NAME = `winCodeSign-${VERSION}`
const URL = `https://github.com/electron-userland/electron-builder-binaries/releases/download/${NAME}/${NAME}.7z`

function cacheRoot(): string {
  const override = process.env.ELECTRON_BUILDER_CACHE
  if (override) return override
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
    return join(local, 'electron-builder', 'Cache')
  }
  return join(homedir(), '.cache', 'electron-builder')
}

function sevenZip(): string {
  const exe = join(
    __dirname,
    '..',
    'node_modules',
    '7zip-bin',
    'win',
    'x64',
    '7za.exe'
  )
  if (!existsSync(exe)) {
    throw new Error(`7za.exe not found at ${exe} — run npm install first`)
  }
  return exe
}

async function fetchArchive(to: string): Promise<void> {
  console.log(`Downloading ${URL}`)
  const response = await fetch(URL)
  if (!response.ok) {
    throw new Error(`Download failed: HTTP ${response.status} ${response.statusText}`)
  }
  const bytes = Buffer.from(await response.arrayBuffer())
  writeFileSync(to, bytes)
  console.log(`  ${(bytes.length / 1024 / 1024).toFixed(1)} MB`)
}

async function main(): Promise<void> {
  if (process.platform !== 'win32') {
    console.log('Not Windows — nothing to do.')
    return
  }

  const dest = join(cacheRoot(), 'winCodeSign', NAME)
  const signtool = join(dest, 'windows-10', 'x64', 'signtool.exe')

  if (existsSync(signtool)) {
    console.log(`Cache already primed: ${dest}`)
    return
  }

  console.log(`Priming ${dest}`)
  mkdirSync(dest, { recursive: true })

  const archive = join(tmpdir(), `${NAME}.7z`)
  try {
    await fetchArchive(archive)

    // -x! patterns drop the macOS tree: the directory entry and its contents.
    // Everything Windows actually needs (signtool, rcedit, the appx tooling)
    // lives under windows-10 / windows-6 and extracts without complaint.
    console.log('Extracting (skipping the macOS tree)...')
    execFileSync(
      sevenZip(),
      ['x', archive, `-o${dest}`, '-x!darwin', '-x!darwin\\*', '-bso0', '-bd', '-y'],
      { stdio: ['ignore', 'inherit', 'inherit'] }
    )
  } finally {
    rmSync(archive, { force: true })
  }

  if (!existsSync(signtool)) {
    throw new Error(`Extraction finished but ${signtool} is missing`)
  }
  console.log(`Done. signtool.exe is in place; npm run dist should now succeed.`)
}

main().catch((err: unknown) => {
  console.error(`\npreCache failed: ${(err as Error).message}`)
  process.exitCode = 1
})
