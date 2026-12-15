/** Resolve the installed engine name from the official kit's pinned dependencies. */
export function nativeOfficeEnginePackage(kit, platform = process.platform, arch = process.arch) {
  const suffix = platform === 'linux' ? '-glibc' : ''
  const name = `@deepseek-ai/libreoffice-kit-${platform}-${arch}${suffix}`
  if (!Object.hasOwn(kit.optionalDependencies ?? {}, name)) {
    throw new Error(`Office engine ${name} is not declared by the installed kit`)
  }
  return name
}
