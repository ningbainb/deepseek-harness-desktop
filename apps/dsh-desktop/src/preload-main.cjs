const { contextBridge, ipcRenderer, webUtils } = require('electron')

// Start and finish use the same drawing in the two isolated documents.
// A wall-clock phase keeps the gold thread moving through navigation.
function paintWake(canvas, blend, overscan = 0, cache, star) {
  // Match the startup canvas to avoid compiling new gradient shaders at the cut.
  const ctx = canvas.getContext('2d',{willReadFrequently:true})
  if (!ctx) return
  const t = Date.now() / 1000
  const {sin, cos, PI} = Math
  ctx.save()
  const scale = canvas.height / (900 + overscan)
  ctx.setTransform(canvas.width/1440, 0, 0, scale, 0, overscan * scale)
  const base = -268
  function rim(d) {
    const y = base + d
    ctx.beginPath()
    ctx.moveTo(-4,y+167)
    ctx.bezierCurveTo(513,y+256, 722,y-316, 1444,y-120)
  }
  // The pale trailing edge reaches the workbench before the darker shoulder.
  if (overscan) {
    for (const [d,width,colour] of [[-25,46,'#9ddffe52'],[-7,13,'#d5f4ff'],[-3,2,'#fff2b4']]) {
      rim(d)
      ctx.strokeStyle = colour
      ctx.lineWidth = width
      ctx.stroke()
    }
    rim(0)
    ctx.lineTo(1444,910)
    ctx.lineTo(-4,910)
    ctx.closePath()
    ctx.clip()
  }
  const line = ctx.createLinearGradient(0,0,1440,0)
  line.addColorStop(0,'#d5fbff42')
  line.addColorStop(.29,'#def9ff')
  line.addColorStop(.58,'#ffdea2')
  line.addColorStop(.83,'#fff4c7')
  line.addColorStop(1,'#d5fbff42')
  const y = 454+sin(t*.8)*26
  const tilt = 145+sin(t*.47)*43
  function ribbon(layer, d, roll) {
    layer.beginPath()
    layer.moveTo(-5,y+tilt+d)
    layer.bezierCurveTo(530,y+tilt+108+d-roll, 758,y-tilt-188+d+roll, 1445,y-tilt+d)
  }
  function water(layer) {
    const surface = layer.createLinearGradient(530,base,840,base+1240)
    surface.addColorStop(0,'#baf7ff')
    surface.addColorStop(.19,'#447bdc')
    surface.addColorStop(.5,'#173989')
    surface.addColorStop(.77,'#0d286a')
    surface.addColorStop(1,'#09568b')
    layer.fillStyle = surface
    layer.fillRect(-1,-1-overscan,1442,902+overscan)
    // A pair of thin, translucent ridges follows the dorsal seam.
    for (const [d,bend,width,opacity] of [[-155,230,226,.036],[-91,137,140,.044],[-74,136,2,.14],[72,-122,70,.038],[82,-116,1,.2],[110,-64,1,.17]]) {
      ribbon(layer,d,bend+sin(t*.83+d)*42)
      layer.strokeStyle = line
      layer.globalAlpha = opacity
      layer.lineWidth = width
      layer.stroke()
    }
  }
  const point = (u,a,b,c,d) => (1-u)**3*a + 3*(1-u)**2*u*b + 3*(1-u)*u*u*c + u**3*d
  const px = u => point(u,-5,530,758,1445)
  // Carry the actual projected inlay off the mesh as it passes the lens.
  const seam = blend<1 && canvas.dataset.seam?.split(',').map(Number)
  const heightAt = u => point(u,y+tilt,y+tilt+108,y-tilt-188,y-tilt)
  const py = u => {
    const height = heightAt(u)
    if (!seam || seam.length!==10) return height
    const column = Math.max(0, Math.min(7.999,4+(px(u)-720)/(180*seam[0])))
    const index = Math.floor(column)+1
    const q = column%1
    const a = seam[Math.max(1,index-1)], b=seam[index], c=seam[index+1], d=seam[Math.min(9,index+2)]
    const projected = b+.5*q*(c-a+q*(2*a-5*b+4*c-d+q*(3*(b-c)+d-a)))
    return projected+(height-projected)*blend
  }
  const u = .5+.29*sin(t*.69)
  const x = px(u), cy = py(u)
  function light(layer, px, py, radius, colour) {
    const spot = layer.createRadialGradient(px,py,0,px,py,radius)
    spot.addColorStop(0,colour)
    spot.addColorStop(1,colour.slice(0,7)+'00')
    layer.fillStyle = spot
    layer.fillRect(px-radius,py-radius,2*radius,2*radius)
  }
  // Rasterize the wide light and translucent ridges once at the target
  // size. The moving glint, projected seam and particles stay independent.
  if (cache) {
    if (!cache.water || cache.water.width!==canvas.width || cache.water.height!==canvas.height) {
      const image = cache.water ??= document.createElement('canvas')
      image.width = canvas.width
      image.height = canvas.height
      const layer = image.getContext('2d',{willReadFrequently:true})
      if (!layer) {
        cache.water = undefined
        ctx.restore()
        if (blend) paintWake(canvas,blend)
        return
      }
      layer.scale(image.width/1440,image.height/900)
      water(layer)
      layer.globalAlpha = 1
      light(layer,x,heightAt(u),480,'#62d9ff56')
    }
    if (!blend) { ctx.restore(); return }
    ctx.save()
    ctx.resetTransform()
    ctx.globalAlpha = blend
    ctx.drawImage(cache.water,0,0)
    ctx.restore()
  } else {
    water(ctx)
    ctx.globalAlpha = blend
    light(ctx,x,cy,480,'#62d9ff56')
  }
  ctx.globalAlpha = blend
  // The glint is a one-off 216px texture. Raster it alongside the water so
  // its two tiny radial gradients do not compile GPU programs during launch.
  const spark = star?.getContext('2d',{willReadFrequently:true})
  if (!spark) {
    light(ctx,x,cy,100,'#ffeabf60')
    light(ctx,x,cy,24,'#ffebadd4')
  }
  if (seam) {
    ctx.beginPath()
    for(let i=0;i<=60;i++) ctx.lineTo(px(i/60),py(i/60))
  } else ribbon(ctx,0,0)
  ctx.globalAlpha=1
  ctx.strokeStyle = blend<.3 ? '#ffdfa1' : line
  ctx.lineWidth = 2.1+3.2*(1-blend)
  ctx.stroke()
  ctx.fillStyle = '#fff9db'
  for (let i=0;i<70;i++) {
    const k = (i*.618034+t*.033)%1
    const off = i<10 ? 0 : cos(i*7.11+t*.22)*357
    const r = i<10 ? 2.4 : .85+(i%5)*.30
    ctx.globalAlpha = blend*(.54+.34*sin(i*23+t*1.9))*sin(PI*k)
    ctx.beginPath()
    ctx.arc(px(k),py(k)+off,r,0,2*PI)
    ctx.fill()
  }
  const glint = spark || ctx
  if (spark) {
    spark.translate(108,108)
    light(spark,0,0,104,'#ffeabf78')
    light(spark,0,0,24,'#ffebadd4')
    spark.fillStyle = '#fff9db'
  } else {
    ctx.globalAlpha = blend
    ctx.translate(x,cy)
  }
  glint.rotate(.17)
  glint.beginPath()
  glint.moveTo(0,-22)
  glint.quadraticCurveTo(1,-2,16,0)
  glint.quadraticCurveTo(1,2,0,22)
  glint.quadraticCurveTo(-1,2,-16,0)
  glint.quadraticCurveTo(-1,-2,0,-22)
  glint.fill()
  ctx.restore()
  if (!spark) return
  // A single small sprite follows the same cubic as the gold seam, even
  // while a busy renderer cannot service requestAnimationFrame callbacks.
  return Array.from({length:65},(_,index) => {
    const phase = t*.69 + index*2*PI/64
    const s = .5+.30*sin(phase)
    const transform = 'translate3d('+(px(s)/2.16)+'%,'+((py(s)+overscan)/2.16)+'%,0) scale('+(1+.14*sin(phase*5))+')'
    return { transform }
  })
}

// The workbench often commits just as the whale turns. Continue the local
// atlas as one texture behind a moving crop. Both animations run on the
// compositor even while the new renderer is busy mounting the workspace.
async function prepareApproach(signal) {
  try {
    const pass = await ipcRenderer.invoke('desktop:whale-arrival')
    if (!pass || signal.aborted || pass.first >= 41 || typeof createImageBitmap !== 'function') return
    // In the handoff each complete whale occupies about one third of the
    // viewport. Decode to that size before upload, keeping the 8:5 cell grid.
    // A 1280px window needs 18.7 MiB here instead of a second 33.2 MiB atlas.
    const cell = Math.max(320,Math.min(globalThis.navigator?.hardwareConcurrency <= 4 ? 320 : 576,16*Math.ceil(innerWidth/48)))
    const image = await createImageBitmap(new Blob([pass.atlas],{type:'image/webp'}), {
      resizeWidth:cell*7, resizeHeight:cell*5/8*6, resizeQuality:'low',
    })
    if (signal.aborted) { image.close(); return }
    signal.addEventListener('abort', () => image.close(), {once:true})
    return { image, frames:pass.frames, first:pass.first }
  } catch {
    // The prepainted wave also works by itself, including during recovery.
  }
}

function continueApproach(pass, signal) {
  if (!pass || signal.aborted) return
  const { image, frames, first } = pass
  const sheet = document.createElement('canvas')
  const target = sheet.getContext('bitmaprenderer')
  if (!target) { image.close(); return }
  sheet.width = image.width
  sheet.height = image.height
  target.transferFromImageBitmap(image)
  Object.assign(sheet.style, {
    position:'absolute', left:'-1px', top:'-1px', width:'4032px', height:'2160px',
    maxWidth:'none', maxHeight:'none', willChange:'transform', pointerEvents:'none',
  })
  const clip = document.createElement('div')
  clip.setAttribute('aria-hidden','true')
  clip.setAttribute('data-dsh-approach',String(first))
  Object.assign(clip.style, {
    position:'fixed', left:'-287px', top:'-179px', width:'574px', height:'358px',
    contain:'strict', overflow:'hidden', pointerEvents:'none', willChange:'transform,opacity', zIndex:'2147483646',
  })
  clip.appendChild(sheet)
  const path = [], cells = []
  const ease = x => { const t=Math.max(0,Math.min(1,x)); return t*t*(3-2*t) }
  // Step between atlas cells, but interpolate travel on high refresh screens.
  // Mirroring at the bow must never tween through zero.
  for (let i=first; i<=42; i++) {
    const cell = Math.min(41,i)
    const [x,y,size,angle,dir] = frames[cell]
    const scale = size*innerWidth/574
    const easing = 'steps(1,end)'
    cells.push({ transform:'translate3d('+(-576*(cell%7))+'px,'+(-360*Math.floor(cell/7))+'px,0)', easing })
    path.push({
      transform:'translate3d('+(x*innerWidth)+'px,'+(y*innerHeight)+'px,0) rotate('+angle+'rad) scale('+(dir*scale)+','+scale+')',
      opacity:ease(i/6)*(1-ease((i-33)/9)), easing:cell===11 ? easing : 'linear',
    })
  }
  const timing = { duration:(42-first)*1000/60, fill:'both' }
  document.body.appendChild(clip)
  const crop = sheet.animate(cells,timing)
  const flight = clip.animate(path,timing)
  function remove() {
    crop.cancel()
    flight.cancel()
    clip.remove()
    sheet.width = sheet.height = 0
    signal.removeEventListener('abort',remove)
  }
  flight.onfinish = remove
  signal.addEventListener('abort',remove,{once:true})
}

function mountWake(lifetime, approach, flight) {
  const canvas = document.createElement('canvas')
  canvas.setAttribute('aria-hidden','true')
  canvas.setAttribute('data-dsh-arrival','')
  // Bake the curved leading edge above the viewport. Only the compositor
  // moves this layer while the workbench lays out and mounts its panels.
  const extra = 540
  // Keep the same motion and crop on small CPUs, with half the pixels to
  // raster and composite while the runtime opens its first connection.
  const budget = globalThis.navigator?.hardwareConcurrency <= 4 ? 0.7 : 1
  const scale = Math.min(devicePixelRatio, 1152*budget/innerWidth, 720*budget/innerHeight)
  canvas.width = Math.max(1, Math.round(innerWidth*scale))
  canvas.height = Math.max(1, Math.round(innerHeight*scale*(1+extra/900)))
  Object.assign(canvas.style, {
    position:'fixed', left:'0', top:'-60%', width:'100%', height:'160%', pointerEvents:'none',
    transformOrigin:'50% 66%', willChange:'transform', zIndex:'2147483646',
  })
  const star = document.createElement('canvas')
  star.width = star.height = 216
  const trail = paintWake(canvas,1,extra,undefined,star)
  const lights = document.createElement('div')
  lights.setAttribute('aria-hidden','true')
  lights.style.cssText = canvas.style.cssText
  lights.setAttribute('data-dsh-wake-light','')
  Object.assign(star.style, {
    position:'absolute', width:'15%', height:'15%', top:'-7.5%', left:'-7.5%',
    willChange:'transform', pointerEvents:'none',
  })
  lights.appendChild(star)
  document.body.append(canvas,lights)
  const twinkle = trail && star.animate(trail,{ duration:6900, iterations:Infinity })
  const glide = fraction => 'translate3d(0,'+(fraction*4.2)+'%,0) scale('+(1+fraction*.14)+')'
  const driftTime = 4200
  const motion = [{ transform:glide(0) }, { transform:glide(1) }]
  const timing = { duration:driftTime, easing:'linear', fill:'forwards' }
  const drift = canvas.animate(motion,timing)
  const starDrift = lights.animate(motion,timing)
  void approach.then(pass => continueApproach(pass,flight.signal)).catch(() => flight.abort())
  let sweep, timeout
  lifetime.signal.addEventListener('abort', () => {
    clearTimeout(timeout)
    drift.cancel()
    starDrift.cancel()
    twinkle?.cancel()
    sweep?.cancel()
    lights.getAnimations().forEach(animation => animation.cancel())
    lights.remove()
    canvas.remove()
    canvas.width = canvas.height = star.width = star.height = 0
  }, { once:true })
  return () => {
    if (lifetime.signal.aborted || sweep) return
    flight.abort()
    const from = glide(Math.min(1,(drift.currentTime || 0)/driftTime))
    drift.cancel()
    starDrift.cancel()
    const path = [{ transform:from }, { transform:'translate3d(0,102%,0) scale(1)' }]
    const exit = { duration:240, easing:'cubic-bezier(.29,.08,.31,1)', fill:'both' }
    lights.animate(path,exit)
    sweep = canvas.animate(path,exit)
    sweep.onfinish = () => lifetime.abort()
    timeout = setTimeout(() => lifetime.abort(), 460)
  }
}

function attachWake() {
  let cache, idle
  function release() {
    if (idle !== undefined) window.cancelIdleCallback(idle)
    idle = undefined
    if (cache?.water) cache.water.width = cache.water.height = 0
    cache = undefined
  }
  const onPause = (_event, paused) => {
    const root = document.documentElement
    if (!root || typeof paused !== 'boolean' || root.hasAttribute('data-launch-paused') === paused) return
    root.toggleAttribute('data-launch-paused', paused)
    if (paused) release()
    document.dispatchEvent(new Event('dsh-launch-visibility'))
  }
  ipcRenderer.on('desktop:launch-paused', onPause)
  window.addEventListener('pagehide', () => {
    ipcRenderer.removeListener('desktop:launch-paused', onPause)
    release()
  }, {once:true})
  if (new URLSearchParams(location.search).get('animation') !== 'voyage') return
  document.addEventListener('visibilitychange',release)
  document.addEventListener('dsh-whale-end',release)
  document.addEventListener('dsh-whale-approach', ({target,detail}) => {
    if (target.id!=='crossing' || !(target instanceof HTMLCanvasElement) || document.hidden ||
        typeof detail!=='string' || detail.length>8192) return
    try { ipcRenderer.send('desktop:whale-approach',JSON.parse(detail)) } catch {}
  })
  document.addEventListener('dsh-whale-light', ({target,detail}) => {
    if (target.id!=='crossing' || !(target instanceof HTMLCanvasElement) || typeof detail!=='number' ||
        !Number.isFinite(detail) || detail<0 || detail>1 || document.hidden) return
    if (!detail) {
      if (!cache && idle===undefined) idle = window.requestIdleCallback(() => {
        idle = undefined
        if (!cache && target.isConnected && !target.hidden && !document.hidden) paintWake(target,0,0,cache = {})
      })
      return
    }
    paintWake(target,detail,0,cache ??= {})
    if (detail===1) release()
  })
}
// End of arrival artwork.

if (process.isMainFrame && location.protocol==='file:' && location.pathname.endsWith('/startup.html')) attachWake()

// The Runtime main window installs the srcdoc navigation guard before load.
if (process.isMainFrame && location.protocol === 'dsh-runtime:' && location.host === 'app') {
  contextBridge.exposeInMainWorld('__dshArtifactSandboxGuarded', true)

  ipcRenderer.on('desktop:whale-island-open', (_event, view) => {
    if (view !== 'game' && view !== 'guide' && view !== 'studio') return
    if (document.documentElement.dataset.dshWhaleIslandReady !== 'true' ||
        new URLSearchParams(location.search).has('desktop-dock-setting')) return
    window.dispatchEvent(new CustomEvent('dsh-open-whale-island', { detail: view }))
  })

  // The blue wave continues the voyage across documents. Particle mode
  // can reveal the workbench directly without a second animation or IPC.
  if (process.env?.DSH_DESKTOP_STARTUP_ANIMATION === 'voyage' &&
      typeof MutationObserver === 'function' && window.performance?.getEntriesByType('navigation')[0]?.type === 'navigate') {
    let first=false
    try { first=!window.sessionStorage.getItem('dsh:arrival') } catch {}
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    if (first && !document.hidden && !motion.matches) {
      const lifetime = new AbortController()
      const { signal } = lifetime
      const stop = () => lifetime.abort()
      const flight = new AbortController()
      const approach = prepareApproach(flight.signal)
      signal.addEventListener('abort', () => flight.abort(), { once:true })
      window.addEventListener('resize', () => flight.abort(), { signal })
      let unveil, timeout, paint
      const observer = new MutationObserver(() => {
        if (!document.body) return
        // A text-only bootstrap placeholder is not an interactive surface.
        // Reveal on the shell, setup prompts, recovery controls or an error.
        if (document.querySelector('[data-pane], [data-dsh-frame], [data-dsh-dock-settings], [class*="sidebarCol"], [class*="centerCol"], [aria-modal="true"], [role="alertdialog"], [data-slot="root"] :is(button,a[href],input,textarea,[contenteditable="true"],[role="button"],[role="alert"])')) {
          try { window.sessionStorage.setItem('dsh:arrival','1') } catch {}
          if (!unveil) return stop()
          observer.disconnect()
          // An overloaded renderer can queue several refreshes before its
          // first shell raster. Reveal on the first responsive paint pair.
          // A click, key or scroll always takes precedence over this fence.
          let previous
          const afterPaint = time => {
            if (signal.aborted) return
            if (previous !== undefined && time-previous < 55 && performance.now()-time < 55) {
              reveal()
            } else {
              previous = time
              paint = requestAnimationFrame(afterPaint)
            }
          }
          paint = requestAnimationFrame(afterPaint)
        } else if (!unveil) {
          unveil=mountWake(lifetime, approach, flight)
          timeout=setTimeout(reveal,3500)
        }
      })
      function reveal() {
        observer.disconnect()
        cancelAnimationFrame(paint)
        clearTimeout(timeout)
        if (unveil) unveil()
        else stop()
      }
      signal.addEventListener('abort', () => {
        observer.disconnect()
        cancelAnimationFrame(paint)
        clearTimeout(timeout)
      }, { once:true })
      window.addEventListener('pagehide', stop, { signal })
      document.addEventListener('visibilitychange', stop, { signal })
      motion.addEventListener('change', stop, { signal })
      for (const type of ['pointerdown','keydown','wheel']) {
        window.addEventListener(type, stop, { capture:true, passive:true, signal })
      }
      observer.observe(document,{childList:true,subtree:true})
    }
  }

  let previewingScenePack = false
  const inConversation = (event) => Boolean(event.target?.closest?.('[data-conversation-content]'))
  window.addEventListener('dragover', (event) => {
    if (event.isTrusted && inConversation(event) && event.dataTransfer?.types.includes('Files')) event.preventDefault()
  }, true)
  window.addEventListener('drop', (event) => {
    if (!event.isTrusted || !inConversation(event)) return
    const files = event.dataTransfer?.files
    if (files?.length !== 1 || !/\.dshpack$/iu.test(files[0].name)) return
    const path = webUtils.getPathForFile(files[0])
    if (!path) return
    event.preventDefault()
    event.stopImmediatePropagation()
    if (previewingScenePack) return
    previewingScenePack = true
    void ipcRenderer.invoke('desktop:scene-pack-drop', path).catch(() => false).finally(() => { previewingScenePack = false })
  }, true)
}

// Sandboxed Electron preloads cannot require sibling files. Keep this entry
// self-contained so the bridge is available before the first local page loads.
function createSubscription(channel, label) {
  return (callback) => {
    if (typeof callback !== 'function') throw new TypeError(`${label} callback must be a function`)
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on(channel, listener)
    return () => ipcRenderer.removeListener(channel, listener)
  }
}

// The main process can complete an import while the task-board plugin is
// still loading its session list. A normal EventEmitter subscription would
// drop that navigation event before the plugin calls onDeepLink(). Keep a
// small bounded queue in the preload (the trusted renderer boundary) and
// replay it when the first listener is installed.
function createBufferedSubscription(channel, label, maxPending = 32, pending = []) {
  const listeners = new Set()
  ipcRenderer.on(channel, (_event, payload) => {
    if (listeners.size === 0) {
      if (pending.length < maxPending) pending.push(payload)
      return
    }
    for (const callback of [...listeners]) {
      try { callback(payload) } catch {}
    }
  })
  return (callback) => {
    if (typeof callback !== 'function') throw new TypeError(label + ' callback must be a function')
    listeners.add(callback)
    if (listeners.size === 1 && pending.length > 0) {
      const queued = pending.splice(0)
      for (const payload of queued) {
        try { callback(payload) } catch {}
      }
    }
    return () => listeners.delete(callback)
  }
}

const runtimeStreamFrames = []
// Tool navigation never queues requests for a disabled or not-yet-mounted plugin.
const desktopToolOwners = new Map()
for (const tool of ['task-board', 'ssh']) {
  ipcRenderer.on(`desktop:tool-open:${tool}`, (_event, request) => {
    if (!request || typeof request !== 'object' || Array.isArray(request)
      || Object.keys(request).sort().join(',') !== 'id,tool' || request.tool !== tool
      || typeof request.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(request.id)) return
    let handled = false
    try { handled = desktopToolOwners.get(tool)?.() === true } catch {}
    ipcRenderer.send('desktop:tool-open-result', { id: request.id, tool, handled })
  })
}

const baseApi = {
  settleRelayBrowser: (receipt) => ipcRenderer.invoke('desktop:relay-browser-settle', receipt),
  openExternalUrl: (url) => ipcRenderer.invoke('desktop:external-url-open', url),
  shellContext: Object.freeze({ mode: 'advanced', platform: process.platform }),
  getContract: () => ipcRenderer.invoke('desktop:contract'),
  getInfo: () => ipcRenderer.invoke('desktop:info'),
  getStatus: () => ipcRenderer.invoke('desktop:status'),
  getRepairStatus: () => ipcRenderer.invoke('desktop:repair-status'),
  retryRepair: () => ipcRenderer.invoke('desktop:repair-retry'),
  statusDataMigration: () => ipcRenderer.invoke('desktop:data-migration-status'),
  chooseDataMigration: () => ipcRenderer.invoke('desktop:data-migration-choose'),
  preflightDataMigration: () => ipcRenderer.invoke('desktop:data-migration-preflight'),
  executeDataMigration: () => ipcRenderer.invoke('desktop:data-migration-execute'),
  getLanGatewayStatus: () => ipcRenderer.invoke('desktop:lan-gateway-status-get'),
  configureLanGateway: (request) => ipcRenderer.invoke('desktop:lan-gateway-configure', request),
  setWindowChromeTheme: (theme, palette) => ipcRenderer.invoke('desktop:window-chrome-theme', theme, palette),
  showNotification: (notification) => ipcRenderer.invoke('desktop:notification-show', notification),
  openWorkspaceFile: (request) => ipcRenderer.invoke('desktop:workspace-file-open', request),
  ...(process.isMainFrame && location.protocol === 'dsh-runtime:' && location.host === 'app' ? {
    openEncryptedSync: (sessionId) => navigator.userActivation?.isActive
      ? ipcRenderer.invoke('desktop:encrypted-sync-open', sessionId)
      : Promise.resolve(false),
    startScreenshotSelection: (bindingToken) => navigator.userActivation?.isActive
      ? ipcRenderer.invoke('desktop:screenshot-start', bindingToken)
      : Promise.resolve(false),
    getScreenshotShortcut: () => ipcRenderer.invoke('desktop:screenshot-shortcut-get'),
    onScreenshotShortcutChanged: createSubscription('desktop:screenshot-shortcut-changed', 'screenshot shortcut'),
    onScreenshotSelection: (callback) => {
      if (typeof callback !== 'function') throw new TypeError('screenshot selection callback must be a function')
      const listener = (_event, payload) => {
        const accepted = callback(payload)
        if (payload?.phase === 'start' && accepted === true) {
          ipcRenderer.send('desktop:screenshot-start-result', payload.requestId)
        }
      }
      ipcRenderer.on('desktop:screenshot-selection', listener)
      return () => ipcRenderer.removeListener('desktop:screenshot-selection', listener)
    },
  } : {}),
  onStatus: createSubscription('desktop:status', 'status'),
  onLanGatewayStatus: createSubscription('desktop:lan-gateway-status', 'LAN gateway status'),
  onStartupActivity: createSubscription('desktop:startup-activity', 'startup activity'),
  onDirectState: createSubscription('desktop:direct-state', 'direct state'),
  onDeepLink: createBufferedSubscription('desktop:deep-link', 'deep link'),
  onDesktopToolOpen: (tool, callback) => {
    if (tool !== 'task-board' && tool !== 'ssh') throw new TypeError('Unknown Desktop tool')
    if (typeof callback !== 'function') throw new TypeError('Desktop tool callback must be a function')
    if (desktopToolOwners.has(tool)) throw new Error('Desktop tool already has a mounted owner')
    desktopToolOwners.set(tool, callback)
    return () => { if (desktopToolOwners.get(tool) === callback) desktopToolOwners.delete(tool) }
  },
  onConversationImported: createSubscription('desktop:conversation-imported', 'conversation imported'),
  onConversationImportBatchProgress: createBufferedSubscription('desktop:conversation-import-batch-progress', 'conversation import batch progress', 128),
  onPluginSettingsOpen: createBufferedSubscription('desktop:plugin-settings-open', 'plugin settings navigation'),
  onNativePageOpen: createBufferedSubscription('desktop:native-page-open', 'native page navigation', 1),
  mutateNativePlugin: (request) => ipcRenderer.invoke('desktop:native-plugin-mutation', request),
  openRuntimeStream: (endpoint, payload) => ipcRenderer.invoke('desktop:runtime-stream-open', { endpoint, payload, flowControl: true }),
  acknowledgeRuntimeStream: (id, sequence) => ipcRenderer.invoke('desktop:runtime-stream-ack', id, sequence),
  writeRuntimeStream: (id, value) => ipcRenderer.invoke('desktop:runtime-stream-write', id, value),
  endRuntimeStream: (id) => ipcRenderer.invoke('desktop:runtime-stream-end', id),
  cancelRuntimeStream: (id) => {
    for (let index = runtimeStreamFrames.length - 1; index >= 0; index--) {
      if (runtimeStreamFrames[index].id === id) runtimeStreamFrames.splice(index, 1)
    }
    return ipcRenderer.invoke('desktop:runtime-stream-cancel', id)
  },
  onRuntimeStream: createBufferedSubscription('desktop:runtime-stream-frame', 'runtime stream', Infinity, runtimeStreamFrames),
  startDragFile: (filePath) => ipcRenderer.invoke('desktop:drag-file', filePath),
}

const api = Object.freeze({
  ...baseApi,
  createAcpInteractionProof: (operation, bodyJson) => process.isMainFrame && navigator.userActivation?.isActive
    ? ipcRenderer.invoke('desktop:acp-interaction-proof', operation, bodyJson)
    : Promise.resolve(undefined),
  confirmMcpAppTool: (challengeId) => process.isMainFrame && navigator.userActivation?.isActive
    ? ipcRenderer.invoke('desktop:mcp-app-tool-confirm', challengeId)
    : Promise.resolve(undefined),
  confirmCheckpointRestore: (challengeId) => process.isMainFrame && navigator.userActivation?.isActive
    ? ipcRenderer.invoke('desktop:checkpoint-restore-confirm', challengeId)
    : Promise.resolve(undefined),
  undoFileOrganization: (sessionId, journalId) => process.isMainFrame && navigator.userActivation?.isActive
    ? ipcRenderer.invoke('desktop:file-organizer-undo', sessionId, journalId)
    : Promise.resolve({ status: 'cancelled' }),
  // Resolves only a File the user supplied; exposes no arbitrary filesystem lookup.
  getDroppedFilePath: (file) => webUtils.getPathForFile(file),
  action: (action) => ipcRenderer.invoke('desktop:action', action),
  helpAction: (action) => ipcRenderer.invoke('desktop:help-action', action),
  toolAction: (action) => ipcRenderer.invoke('desktop:tool-action', action),
  getDockEntryState: () => ipcRenderer.invoke('desktop:dock-entry-state'),
  listDockDestinations: () => ipcRenderer.invoke('desktop:dock-destinations'),
  dismissDockNudge: (reason) => ipcRenderer.invoke('desktop:dock-nudge-dismiss', reason),
  getGrowthShortcutPinned: () => ipcRenderer.invoke('desktop:growth-shortcut-get'),
  setGrowthShortcutPinned: pinned => ipcRenderer.invoke('desktop:growth-shortcut-set', pinned),
  onGrowthShortcutChanged: createSubscription('desktop:growth-shortcut-changed', 'growth shortcut change'),
  openExtensionDock: (options) => ipcRenderer.invoke('desktop:dock-open', options),
  claimStarPrompt: () => ipcRenderer.invoke('desktop:star-prompt-claim'),
  recordStarPromptSuccess: (sessionId, turn) => process.isMainFrame
    ? ipcRenderer.invoke('desktop:star-prompt-success', sessionId, turn)
    : Promise.resolve(false),
  claimReleaseGuide: () => ipcRenderer.invoke('desktop:release-guide-claim'),
  getReleaseGuideState: () => ipcRenderer.invoke('desktop:release-guide-state'),
  requestPluginInstall: (source) => ipcRenderer.invoke('desktop:plugin-install-request', source),
  getUpdateStatus: () => ipcRenderer.invoke('desktop:update-status'),
  getUpdateChannel: () => ipcRenderer.invoke('desktop:update-channel-get'),
  setUpdateChannel: (channel) => ipcRenderer.invoke('desktop:update-channel-set', channel),
  getUpdateDownloadRoute: () => ipcRenderer.invoke('desktop:update-download-route-get'),
  setUpdateDownloadRoute: (route) => ipcRenderer.invoke('desktop:update-download-route-set', route),
  checkForUpdates: () => ipcRenderer.invoke('desktop:update-check'),
  dismissUpdate: () => ipcRenderer.invoke('desktop:update-dismiss'),
  installUpdate: () => ipcRenderer.invoke('desktop:update-install'),
  getSettingsWindowBounds: () => ipcRenderer.invoke('desktop:settings-window-bounds-get'),
  setSettingsWindowBounds: (bounds) => ipcRenderer.invoke('desktop:settings-window-bounds-set', bounds),
  settingsOpened: () => ipcRenderer.invoke('desktop:settings-opened'),
  recordValueModeEvent: (event) => ipcRenderer.invoke('desktop:value-mode-event', event),
  recordFeatureEvent: (event) => ipcRenderer.invoke('desktop:feature-event', event),
  listSkills: () => ipcRenderer.invoke('desktop:skills-list'),
  openConversationImport: () => ipcRenderer.invoke('desktop:conversation-import-open'),
  probeConversationSources: () => ipcRenderer.invoke('desktop:conversation-import-probe'),
  scanConversationSources: () => ipcRenderer.invoke('desktop:conversation-import-scan'),
  previewConversationImport: (options) => ipcRenderer.invoke('desktop:conversation-import-preview', options),
  confirmConversationImport: (planId) => ipcRenderer.invoke('desktop:conversation-import-confirm', planId),
  pickProjectDirectory: () => ipcRenderer.invoke('desktop:conversation-import-pick-directory'),
  pickConversationSourceDirectory: (sourceKind) => ipcRenderer.invoke('desktop:conversation-import-pick-source-directory', sourceKind),
  previewConversationImportBatch: (options) => ipcRenderer.invoke('desktop:conversation-import-batch-preview', options),
  confirmConversationImportBatch: (planId) => ipcRenderer.invoke('desktop:conversation-import-batch-confirm', planId),
  cancelConversationImportBatch: (planId) => ipcRenderer.invoke('desktop:conversation-import-batch-cancel', planId),
  searchConversationContent: (query, options) => ipcRenderer.invoke('desktop:conversation-import-search-content', query, options),
  onUpdateStatus: createSubscription('desktop:update-status', 'update status'),
})

contextBridge.exposeInMainWorld('dshDesktop', api)
