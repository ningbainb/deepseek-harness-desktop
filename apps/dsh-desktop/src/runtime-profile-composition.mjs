export function installDesktopProfileComposition(ctx, { rootUrl, compose, prepare, acceptPreparedBoot }) {
  return ctx.on('loader/patch-context', (entry, next) => {
    const { id, name, config } = entry.options
    if (name !== 'cordis:include' || config?.path !== rootUrl) return next()
    let prepared
    // app-boot checks compatibility before mounting its root Include. Later
    // updates can carry raw SDK patches without Desktop's current overrides.
    const bootstrap = acceptPreparedBoot
    acceptPreparedBoot = undefined
    if (bootstrap && id === 'include' && Array.isArray(config.patches)) {
      prepared = bootstrap(config.patches)
    } else {
      const patches = compose()
      if (!Array.isArray(patches)) throw new TypeError('Desktop profile composition must return a synchronous patch array')
      prepared = prepare(patches)
    }
    if (!Array.isArray(prepared)) throw new TypeError('Desktop profile preparation must return a synchronous patch array')
    entry.options.config = { ...config, patches: prepared }
    return next()
  })
}
