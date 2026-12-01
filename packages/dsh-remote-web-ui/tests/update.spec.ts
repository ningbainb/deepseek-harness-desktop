/** The host-side update logic: version precedence, profile detection,
 * registry checks, and the pnpm run (all seams injected — no real disk,
 * network, or process access beyond the temporary fixture directory). */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from "node:events"
import {
  checkUpdates,
  compareVersions,
  familyChildren,
  findProfile,
  isLinkedSpec,
  parseSemver,
  resolveAnchorManifest,
  resolveUpdateTarget,
  runUpdate,
} from "../src/update.ts"

// Published profiles keep their original package identities across upgrades.
const AGGREGATE_PACKAGE = '@linxin666/dsh-web-ui-all'
const canonicalAggregate = '@ningbainb/dsh-web-ui-all'

/** One temp fixture root per suite; removed after each test. */
let fixture: string | undefined

function makeFixture(): string {
  fixture = mkdtempSync(join(tmpdir(), 'dsh-update-test-'))
  return fixture
}

afterEach(() => {
  if (fixture !== undefined) {
    rmSync(fixture, { recursive: true, force: true })
    fixture = undefined
  }
})

/** Write one package manifest under the fixture. */
function writeManifest(dir: string, manifest: Record<string, unknown>): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "package.json"), JSON.stringify(manifest))
}

/** The standard npm-style profile fixture (aggregate + one child). */
function npmFixture(anchorVersion = "0.1.10", childVersion = "0.1.10"): string {
  const root = makeFixture()
  const profileDir = join(root, 'profiles', 'web')
  writeManifest(join(profileDir), {
    name: "dsh-profile-web",
    private: true,
    dependencies: { [AGGREGATE_PACKAGE]: "^0.1.10" },
  })
  const anchorDir = join(profileDir, 'node_modules', '@linxin666', 'dsh-web-ui-all')
  writeManifest(anchorDir, {
    name: AGGREGATE_PACKAGE,
    version: anchorVersion,
    dependencies: { '@linxin666/dsh-ssh': '^0.1.10' },
  })
  writeManifest(join(profileDir, 'node_modules', '@linxin666', 'dsh-ssh'), {
    name: '@linxin666/dsh-ssh',
    version: childVersion,
  })
  return join(anchorDir, "package.json")
}

describe("parseSemver", () => {
  it("parses release and prerelease versions", () => {
    expect(parseSemver("0.1.10")).toEqual({ major: 0, minor: 1, patch: 10, prerelease: [] })
    expect(parseSemver("v1.2.3-rc.1")).toEqual({ major: 1, minor: 2, patch: 3, prerelease: ["rc", "1"] })
    expect(parseSemver("1.2.3+build.5")?.prerelease).toEqual([])
  })
  it("rejects malformed versions", () => {
    expect(parseSemver("abc")).toBeUndefined()
    expect(parseSemver("1.2")).toBeUndefined()
    expect(parseSemver("1.2.3.4")).toBeUndefined()
  })
})

describe("compareVersions", () => {
  it("orders releases numerically", () => {
    expect(compareVersions("0.1.9", "0.1.10")).toBeLessThan(0)
    expect(compareVersions("0.1.10", "0.1.10")).toBe(0)
    expect(compareVersions("1.0.0", "0.9.9")).toBeGreaterThan(0)
  })
  it("orders prereleases below their release", () => {
    expect(compareVersions("0.1.11-rc.1", "0.1.11")).toBeLessThan(0)
    expect(compareVersions("0.1.10", "0.1.11-rc.1")).toBeLessThan(0)
  })
  it("orders prerelease identifiers per semver", () => {
    expect(compareVersions("0.1.11-rc.1", "0.1.11-rc.2")).toBeLessThan(0)
    expect(compareVersions("0.1.11-rc.10", "0.1.11-rc.9")).toBeGreaterThan(0)
    // Alphanumeric identifiers compare lexicographically: beta < rc.
    expect(compareVersions("0.1.11-rc.1", "0.1.11-beta.1")).toBeGreaterThan(0)
    expect(compareVersions("0.1.11-alpha", "0.1.11-rc")).toBeLessThan(0)
  })
  it("sorts unparseable versions below parseable ones", () => {
    expect(compareVersions("garbage", "0.1.10")).toBeLessThan(0)
    expect(compareVersions("garbage", "junk")).toBe(0)
  })
})

describe("isLinkedSpec", () => {
  it("recognizes link/file/relative specs", () => {
    expect(isLinkedSpec("link:../packages/x")).toBe(true)
    expect(isLinkedSpec("file:../x")).toBe(true)
    expect(isLinkedSpec("../x")).toBe(true)
    expect(isLinkedSpec("./x")).toBe(true)
  })
  it("leaves registry specs alone", () => {
    expect(isLinkedSpec("^0.1.10")).toBe(false)
    expect(isLinkedSpec("0.1.10")).toBe(false)
    expect(isLinkedSpec(undefined)).toBe(false)
  })
})

describe("familyChildren", () => {
  it("collects family-scope dependencies only", () => {
    expect(familyChildren({
      dependencies: {
        "@linxin666/dsh-ssh": "^0.1.10",
        "react": "^18.2.0",
      },
    })).toEqual(["@linxin666/dsh-ssh"])
    expect(familyChildren({})).toEqual([])
  })
})

describe("findProfile", () => {
  it("walks up to the dsh-profile-* manifest", () => {
    const anchor = npmFixture()
    expect(findProfile(anchor)).toEqual({ name: "web", dir: join(fixture!, "profiles", "web") })
  })
  it("returns undefined outside a profile", () => {
    const root = makeFixture()
    const dir = join(root, 'checkout', 'packages', 'dsh-web-ui-all')
    writeManifest(dir, { name: AGGREGATE_PACKAGE, version: "0.1.10" })
    expect(findProfile(join(dir, "package.json"))).toBeUndefined()
  })
})

describe("resolveAnchorManifest", () => {
  it.each([
    [[canonicalAggregate, AGGREGATE_PACKAGE], canonicalAggregate],
    [[AGGREGATE_PACKAGE, '@ningbainb/dsh-remote-web-ui'], AGGREGATE_PACKAGE],
    [['@ningbainb/dsh-remote-web-ui'], '@ningbainb/dsh-remote-web-ui'],
    [['@linxin666/dsh-remote-web-ui'], '@linxin666/dsh-remote-web-ui'],
  ] as const)("resolves installed package identities %j", (installed, selected) => {
    const manifests = new Set(installed.map(name => name + '/package.json'))
    expect(resolveAnchorManifest(spec => {
      if (manifests.has(spec)) return spec
      throw new Error('missing')
    })).toBe(selected + '/package.json')
  })
  it("prefers the aggregate over the self package", () => {
    const resolve = (specifier: string) => {
      if (specifier.startsWith(AGGREGATE_PACKAGE)) return "/pkg/all/package.json"
      throw new Error("missing")
    }
    expect(resolveAnchorManifest(resolve)).toBe("/pkg/all/package.json")
  })
  it("falls back to the self package", () => {
    const resolve = (specifier: string) => {
      if (specifier.includes("dsh-remote-web-ui")) return "/pkg/self/package.json"
      throw new Error("missing")
    }
    expect(resolveAnchorManifest(resolve)).toBe("/pkg/self/package.json")
  })
  it("returns undefined when nothing resolves", () => {
    expect(resolveAnchorManifest(() => { throw new Error("missing") })).toBeUndefined()
  })
})

describe("checkUpdates", () => {
  it.each([
    { profileSpec: 'workspace:*', childSpec: '^1.0.0' },
    { profileSpec: 'file:../aggregate', childSpec: 'workspace:^' },
    { profileSpec: '1.0.0', childSpec: 'workspace:*' },
  ])("keeps a workspace installation offline with %o", async ({ profileSpec, childSpec }) => {
    const profileDir = join(makeFixture(), 'profiles', 'web')
    const pkg = (name: string) => join(profileDir, 'node_modules', name)
    const child = '@ningbainb/nbfast'
    writeManifest(profileDir, { name: 'dsh-profile-web', dependencies: { [canonicalAggregate]: profileSpec } })
    writeManifest(pkg(canonicalAggregate), { name: canonicalAggregate, version: '1.0.0', dependencies: { [child]: childSpec } })
    writeManifest(pkg(child), { name: child, version: '0.5.0' })
    const anchorManifestPath = join(pkg(canonicalAggregate), 'package.json')
    const fetchLatest = vi.fn(async () => '9.9.9')
    expect(await checkUpdates({ anchorManifestPath, resolve: spec => pkg(spec), fetchLatest })).toEqual({
      mode: 'link', profileName: 'web', anchor: canonicalAggregate, outdated: false,
      packages: [
        { name: canonicalAggregate, current: '1.0.0', outdated: false },
        { name: child, current: '0.5.0', outdated: false },
      ],
    })
    expect(fetchLatest).not.toHaveBeenCalled()
    expect(resolveUpdateTarget({ anchorManifestPath })).toEqual({ error: 'link' })
  })
  it("updates registry-managed members under their installed identities in a mixed-scope profile", async () => {
    const profileDir = join(makeFixture(), 'profiles', 'web')
    const pkg = (name: string) => join(profileDir, 'node_modules', name)
    const names = [canonicalAggregate, '@ningbainb/nbfast', '@linxin666/dsh-particle-theme']
    writeManifest(profileDir, { name: 'dsh-profile-web', dependencies: { [canonicalAggregate]: '^1.0.0' } })
    writeManifest(pkg(canonicalAggregate), { name: canonicalAggregate, version: '1.0.0',
      dependencies: { [names[1]]: '1.0.0', [names[2]]: '1.0.0', '@deepseek-ai/sdk': '1.0.0' } })
    for (const name of names.slice(1)) writeManifest(pkg(name), { name, version: '1.0.0' })
    const anchorManifestPath = join(pkg(canonicalAggregate), 'package.json')
    const fetchLatest = vi.fn(async () => '1.0.1')
    const status = await checkUpdates({ anchorManifestPath, resolve: spec => pkg(spec), fetchLatest })
    expect(status.mode).toBe('npm')
    expect(status.packages).toEqual(names.map(name => ({ name, current: '1.0.0', latest: '1.0.1', outdated: true })))
    expect(fetchLatest.mock.calls).toEqual(names.map(name => [name]))
    expect(resolveUpdateTarget({ anchorManifestPath })).toEqual({ profileName: 'web', profileDir, packages: names })
  })
  it("reports an outdated npm install with per-package comparison", async () => {
    const anchor = npmFixture("0.1.10", "0.1.9")
    const status = await checkUpdates({
      anchorManifestPath: anchor,
      resolve: (specifier) => {
        if (specifier === "@linxin666/dsh-ssh/package.json") {
          return join(fixture!, "profiles", "web", "node_modules", "@linxin666", "dsh-ssh", "package.json")
        }
        return join(fixture!, "profiles", "web", "node_modules", "@linxin666", "dsh-web-ui-all", "package.json")
      },
      fetchLatest: async (name) => name === AGGREGATE_PACKAGE ? "0.1.11" : "0.1.10",
    })
    expect(status.mode).toBe("npm")
    expect(status.profileName).toBe("web")
    expect(status.anchor).toBe(AGGREGATE_PACKAGE)
    expect(status.outdated).toBe(true)
    expect(status.packages).toEqual([
      { name: AGGREGATE_PACKAGE, current: "0.1.10", latest: "0.1.11", outdated: true },
      { name: "@linxin666/dsh-ssh", current: "0.1.9", latest: "0.1.10", outdated: true },
    ])
  })
  it("reports up-to-date when versions match", async () => {
    const anchor = npmFixture("0.1.10", "0.1.10")
    const status = await checkUpdates({
      anchorManifestPath: anchor,
      resolve: () => join(fixture!, "profiles", "web", "node_modules", "@linxin666", "dsh-web-ui-all", "package.json"),
      fetchLatest: async () => "0.1.10",
    })
    expect(status.mode).toBe("npm")
    expect(status.outdated).toBe(false)
  })
  it("flags a link install as dev mode", async () => {
    const root = makeFixture()
    const profileDir = join(root, 'profiles', 'web')
    writeManifest(join(profileDir), {
      name: "dsh-profile-web",
      dependencies: { [AGGREGATE_PACKAGE]: "link:../../../code/dsh-web-ui/packages/dsh-web-ui-all" },
    })
    const anchorDir = join(profileDir, 'node_modules', '@linxin666', 'dsh-web-ui-all')
    writeManifest(anchorDir, { name: AGGREGATE_PACKAGE, version: "0.1.10", dependencies: {} })
    const status = await checkUpdates({
      anchorManifestPath: join(anchorDir, "package.json"),
      resolve: () => join(anchorDir, "package.json"),
      fetchLatest: async () => "0.1.11",
    })
    expect(status.mode).toBe("link")
    // The version comparison still reports the npm release honestly; only the
    // update itself is refused for dev installs.
    expect(status.outdated).toBe(true)
  })
  it("reports registry outage when every probe fails", async () => {
    const anchor = npmFixture()
    const status = await checkUpdates({
      anchorManifestPath: anchor,
      resolve: () => join(fixture!, "profiles", "web", "node_modules", "@linxin666", "dsh-web-ui-all", "package.json"),
      fetchLatest: async () => undefined,
    })
    expect(status.error).toBe("registry-unreachable")
    expect(status.outdated).toBe(false)
  })
  it("reports missing when the anchor is absent", async () => {
    const status = await checkUpdates({
      anchorManifestPath: undefined,
      resolve: () => undefined,
      fetchLatest: async () => "0.1.11",
    })
    expect(status.mode).toBe("missing")
  })
})

describe("resolveUpdateTarget", () => {
  it("resolves the npm target with anchor + children", () => {
    const anchor = npmFixture()
    const target = resolveUpdateTarget({ anchorManifestPath: anchor })
    expect(target).toEqual({
      profileName: "web",
      profileDir: join(fixture!, "profiles", "web"),
      packages: [AGGREGATE_PACKAGE, "@linxin666/dsh-ssh"],
    })
  })
  it("rejects a link install", () => {
    const root = makeFixture()
    const profileDir = join(root, 'profiles', 'web')
    writeManifest(join(profileDir), {
      name: "dsh-profile-web",
      dependencies: { [AGGREGATE_PACKAGE]: "link:../x" },
    })
    const anchorDir = join(profileDir, 'node_modules', '@linxin666', 'dsh-web-ui-all')
    writeManifest(anchorDir, { name: AGGREGATE_PACKAGE, version: "0.1.10" })
    expect(resolveUpdateTarget({ anchorManifestPath: join(anchorDir, "package.json") })).toEqual({ error: "link" })
  })
  it("rejects a missing anchor", () => {
    expect(resolveUpdateTarget({ anchorManifestPath: undefined })).toEqual({ error: "not-found" })
  })
})

/** A fake child process with piped stdio for runUpdate seam tests. */
class FakeChild extends EventEmitter {
  stdout = new EventEmitter()
  stderr = new EventEmitter()
  killed = false
  pid = 1000
  constructor(public exit: number | null, public spawnError?: Error) {
    super()
  }
  kill(): boolean {
    this.killed = true
    return true
  }
  run(exit: number | null): void {
    this.emit("close", exit)
  }
  fail(error: Error): void {
    this.emit("error", error)
  }
  emitOutput(text: string): void {
    this.stdout.emit("data", Buffer.from(text))
  }
}

describe("runUpdate", () => {
  /** Dispatch one fake child per spawned command for fallback-chain tests. */
  function dispatchFake(spawns: Readonly<Record<string, FakeChild>>) {
    const order: string[] = []
    const argo: Array<{ command: string; args: unknown; options: unknown }> = []
    const spawnImpl = ((command: string, args: unknown, options: unknown) => {
      order.push(command)
      argo.push({ command, args, options })
      const child = spawns[command]
      if (child === undefined) throw new Error("unexpected command: " + command)
      return child
    }) as never
    return { spawnImpl, order, argo }
  }
  it("spawns pnpm update with the packages and resolves on success", async () => {
    let spawned: { command: string; args: string[]; cwd: string } | undefined
    const child = new FakeChild(0)
    const spawnImpl = ((command: string, args: string[], options: { cwd: string }) => {
      spawned = { command, args, cwd: options.cwd }
      return child
    }) as never
    const promise = runUpdate({ profileDir: "/p", packages: ["a", "b"], spawnImpl })
    child.emitOutput("Progress 1/2")
    child.run(0)
    const result = await promise
    expect(spawned).toEqual({ command: "pnpm", args: ["update", "a", "b"], cwd: "/p" })
    expect(result).toEqual({ ok: true, exitCode: 0, output: "Progress 1/2" })
  })
  it("passes only the prepared environment to the managed updater", async () => {
    const child = new FakeChild(0)
    const { spawnImpl, argo } = dispatchFake({ pnpm: child })
    const environment = { PATH: 'fixture-bin', NPM_TOKEN: 'fixture-registry-token' }
    const promise = runUpdate({ profileDir: '/p', packages: ['a'], spawnImpl, environment })
    child.run(0)
    expect((await promise).ok).toBe(true)
    expect(argo[0]?.options).toMatchObject({ env: environment })
  })
  it("passes only registry auth to a standalone updater and excludes it from Windows cleanup", async () => {
    vi.useFakeTimers()
    try {
      vi.stubEnv('NPM_TOKEN', 'fixture-registry-token')
      vi.stubEnv('DSH_TEST_AMBIENT_SECRET', 'fixture-secret')
      vi.stubEnv('UNRELATED_BUILD_SETTING', 'fixture-opaque-value')
      vi.stubEnv('HTTPS_PROXY', 'http://fixture-user:fixture-credential@proxy.example.test:8080')
      const { spawnImpl, argo } = dispatchFake({ pnpm: new FakeChild(null), taskkill: new FakeChild(0) })
      const promise = runUpdate({ profileDir: '/p', packages: ['a'], spawnImpl, platform: 'win32', timeoutMs: 1000 })
      vi.advanceTimersByTime(1000)
      expect((await promise).errorCode).toBe('timeout')
      expect(argo.map(entry => entry.command)).toEqual(['pnpm', 'taskkill'])
      const [updater, cleanup] = argo.map(entry => (entry.options as { env?: NodeJS.ProcessEnv }).env)
      expect(updater).toHaveProperty('NPM_TOKEN', 'fixture-registry-token')
      expect(cleanup).not.toHaveProperty('NPM_TOKEN')
      for (const env of [updater, cleanup]) {
        expect(Object.keys(env ?? {}).some(key => key.toUpperCase() === 'PATH')).toBe(true)
        expect(Object.keys(env ?? {}).some(key => key.toUpperCase() === 'HTTPS_PROXY')).toBe(false)
        expect(env).not.toHaveProperty('DSH_TEST_AMBIENT_SECRET')
        expect(env).not.toHaveProperty('UNRELATED_BUILD_SETTING')
      }
    } finally {
      vi.unstubAllEnvs()
      vi.useRealTimers()
    }
  })
  it("reports pnpm-failed on a non-zero exit", async () => {
    const child = new FakeChild(1)
    const spawnImpl = (() => child) as never
    const promise = runUpdate({ profileDir: "/p", packages: ["a"], spawnImpl })
    child.run(1)
    const result = await promise
    expect(result.ok).toBe(false)
    expect(result.errorCode).toBe("pnpm-failed")
    expect(result.exitCode).toBe(1)
  })
  it("falls back to corepack when pnpm is missing and succeeds", async () => {
    const pnpmError = Object.assign(new Error("spawn pnpm ENOENT"), { code: "ENOENT" })
    const pnpm = new FakeChild(null)
    const corepack = new FakeChild(0)
    const { spawnImpl, order } = dispatchFake({ pnpm, corepack })
    const promise = runUpdate({ profileDir: "/p", packages: ["a"], spawnImpl })
    pnpm.fail(pnpmError)
    corepack.emitOutput("corepack pnpm 1/2")
    corepack.run(0)
    const result = await promise
    expect(order).toEqual(["pnpm", "corepack"])
    expect(result).toEqual({ ok: true, exitCode: 0, output: "corepack pnpm 1/2" })
  })
  it("falls back to npx when pnpm and corepack are missing and succeeds", async () => {
    const error = Object.assign(new Error("ENOENT"), { code: "ENOENT" })
    const pnpm = new FakeChild(null)
    const corepack = new FakeChild(null)
    const npx = new FakeChild(0)
    const { spawnImpl, order } = dispatchFake({ pnpm, corepack, npx })
    const promise = runUpdate({ profileDir: "/p", packages: ["a"], spawnImpl })
    pnpm.fail(error)
    corepack.fail(error)
    npx.emitOutput("npx pnpm ok")
    npx.run(0)
    const result = await promise
    expect(order).toEqual(["pnpm", "corepack", "npx"])
    expect(result.ok).toBe(true)
    expect(result.output).toBe("npx pnpm ok")
  })
  it("reports pnpm-missing once pnpm, corepack and npx are all ENOENT", async () => {
    const error = Object.assign(new Error("ENOENT"), { code: "ENOENT" })
    const pnpm = new FakeChild(null)
    const corepack = new FakeChild(null)
    const npx = new FakeChild(null)
    const { spawnImpl, order } = dispatchFake({ pnpm, corepack, npx })
    const promise = runUpdate({ profileDir: "/p", packages: ["a"], spawnImpl })
    pnpm.fail(error)
    corepack.fail(error)
    npx.fail(error)
    const result = await promise
    expect(order).toEqual(["pnpm", "corepack", "npx"])
    expect(result.ok).toBe(false)
    expect(result.errorCode).toBe("pnpm-missing")
    expect(result.error).toContain("pnpm")
  })
  it("kills and reports timeout", async () => {
    vi.useFakeTimers()
    const child = new FakeChild(null)
    const spawnImpl = (() => child) as never
    const promise = runUpdate({
      profileDir: "/p",
      packages: ["a"],
      spawnImpl,
      timeoutMs: 1000,
      platform: "linux",
    })
    vi.advanceTimersByTime(1000)
    const result = await promise
    expect(child.killed).toBe(true)
    expect(result.ok).toBe(false)
    expect(result.errorCode).toBe("timeout")
    vi.useRealTimers()
  })
  it("routes .cmd shims through a hidden shell on win32", async () => {
    const optionsSeen: unknown[] = []
    const child = new FakeChild(0)
    const spawnImpl = ((_command: string, _args: unknown[], options: unknown) => {
      optionsSeen.push(options)
      return child
    }) as never
    const promise = runUpdate({ profileDir: "/p", packages: ["a"], spawnImpl, platform: "win32" })
    child.run(0)
    await promise
    expect(optionsSeen[0]).toMatchObject({ shell: true, windowsHide: true })
  })
  it("keeps POSIX spawns shell-free", async () => {
    const optionsSeen: unknown[] = []
    const child = new FakeChild(0)
    const spawnImpl = ((_command: string, _args: unknown[], options: unknown) => {
      optionsSeen.push(options)
      return child
    }) as never
    const promise = runUpdate({ profileDir: "/p", packages: ["a"], spawnImpl, platform: "darwin" })
    child.run(0)
    await promise
    expect(optionsSeen[0]).not.toHaveProperty("shell")
  })
  it("falls back on win32 when cmd reports the shim missing", async () => {
    const pnpm = new FakeChild(1)
    const corepack = new FakeChild(0)
    const { spawnImpl, order } = dispatchFake({ pnpm, corepack })
    const promise = runUpdate({ profileDir: "/p", packages: ["a"], spawnImpl, platform: "win32" })
    pnpm.stderr.emit("data", Buffer.from("'pnpm' is not recognized as an internal or external command, operable program or batch file."))
    pnpm.run(1)
    corepack.emitOutput("corepack pnpm ok")
    corepack.run(0)
    const result = await promise
    expect(order).toEqual(["pnpm", "corepack"])
    expect(result.ok).toBe(true)
    // Output accumulates across candidates (the cmd "not recognized" stderr
    // stays in the tail) — the success output must be present.
    expect(result.output).toContain("corepack pnpm ok")
  })
  it("keeps pnpm-failed on win32 for non-missing errors", async () => {
    const child = new FakeChild(1)
    const spawnImpl = (() => child) as never
    const promise = runUpdate({ profileDir: "/p", packages: ["a"], spawnImpl, platform: "win32" })
    child.stderr.emit("data", Buffer.from("ERR_PNPM_OUTDATED_LOCKFILE Cannot proceed"))
    child.run(1)
    const result = await promise
    expect(result.ok).toBe(false)
    expect(result.errorCode).toBe("pnpm-failed")
  })
  it("does not misclassify a real corepack failure after pnpm missing on win32", async () => {
    // pnpm's 'not recognized' stderr must not bleed into corepack's own
    // diagnostic window and turn a real failure into a (wrong) fallback to npx.
    const pnpm = new FakeChild(1)
    const corepack = new FakeChild(1)
    const npx = new FakeChild(0)
    const { spawnImpl, order } = dispatchFake({ pnpm, corepack, npx })
    const promise = runUpdate({ profileDir: "/p", packages: ["a"], spawnImpl, platform: "win32" })
    pnpm.stderr.emit("data", Buffer.from("'pnpm' is not recognized as an internal or external command, operable program or batch file."))
    pnpm.run(1)
    corepack.stderr.emit("data", Buffer.from("ERR_PNPM_OUTDATED_LOCKFILE Cannot proceed"))
    corepack.run(1)
    const result = await promise
    expect(order).toEqual(["pnpm", "corepack"])
    expect(result.ok).toBe(false)
    expect(result.errorCode).toBe("pnpm-failed")
  })
  it("does not advance two candidates when error precedes close", async () => {
    // error(ENOENT) then close(null) is the same missing-command event twice:
    // the once/settled guard must only advance the chain one level, then the
    // next candidate runs to success.
    const pnpmError = Object.assign(new Error("spawn pnpm ENOENT"), { code: "ENOENT" })
    const pnpm = new FakeChild(null)
    const corepack = new FakeChild(0)
    const { spawnImpl, order } = dispatchFake({ pnpm, corepack })
    const promise = runUpdate({ profileDir: "/p", packages: ["a"], spawnImpl })
    pnpm.fail(pnpmError)
    pnpm.run(null)
    corepack.emitOutput("corepack pnpm ok")
    corepack.run(0)
    const result = await promise
    expect(order).toEqual(["pnpm", "corepack"])
    expect(result.ok).toBe(true)
    expect(result.output).toContain("corepack pnpm ok")
  })
  it("kills the process tree on win32 timeout and never respawns the next candidate", async () => {
    vi.useFakeTimers()
    const pnpmError = Object.assign(new Error("spawn pnpm ENOENT"), { code: "ENOENT" })
    const pnpm = new FakeChild(null)
    const corepack = new FakeChild(null)
    const taskkill = new FakeChild(0)
    const { spawnImpl, order, argo } = dispatchFake({ pnpm, corepack, taskkill })
    corepack.pid = 4242
    const promise = runUpdate({ profileDir: "/p", packages: ["a"], spawnImpl, platform: "win32", timeoutMs: 1000 })
    pnpm.fail(pnpmError)
    vi.advanceTimersByTime(1000)
    const result = await promise
    expect(order).toEqual(["pnpm", "corepack", "taskkill"])
    const killed = argo.find(entry => entry.command === "taskkill")
    expect(killed?.args).toEqual(["/pid", "4242", "/t", "/f"])
    expect(killed?.options).toMatchObject({ stdio: "ignore", windowsHide: true })
    // The killed corepack's late close must not spawn a third candidate.
    corepack.run(null)
    expect(order).toEqual(["pnpm", "corepack", "taskkill"])
    expect(result.ok).toBe(false)
    expect(result.errorCode).toBe("timeout")
    vi.useRealTimers()
  })
})
