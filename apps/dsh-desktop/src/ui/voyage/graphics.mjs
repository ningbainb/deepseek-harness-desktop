// Keep a single source per sheet. The close-up must be raster-ready before
// its first pose. Image.decode() alone can defer the WebP software decode
// until the first draw reaches a CPU-backed canvas.
export function loadAtlas(url, signal, {image = new Image(), raster = false} = {}) {
  let request
  const atlas = { source:null, closed:false, close }
  const deadline = setTimeout(close, 2500)
  function close() {
    if (atlas.closed) return
    atlas.closed = true
    clearTimeout(deadline)
    signal.removeEventListener('abort', close)
    request?.abort()
    image.removeAttribute('src')
    atlas.source?.close?.()
    atlas.source = null
  }
  if (signal.aborted) {
    close()
    return atlas
  }
  signal.addEventListener('abort', close, {once:true})
  function ready(source) {
    clearTimeout(deadline)
    if (atlas.closed) source.close?.()
    else atlas.source = source
  }
  function decodeImage() {
    if (atlas.closed) return
    image.decoding = 'async'
    image.fetchPriority = 'low'
    image.src = url
    image.decode().then(() => ready(image), close)
  }
  if (raster && typeof createImageBitmap === 'function') {
    request = new AbortController()
    fetch(url,{signal:request.signal,priority:'low'}).then(async response => {
      if (!response.ok) throw new Error('Whale sheet unavailable')
      const bytes = await response.blob()
      request.signal.throwIfAborted()
      return createImageBitmap(bytes)
    }).then(ready,decodeImage)
  } else decodeImage()
  return atlas
}

// Both shaders compile on one dedicated thread. Only one pose and one
// sea frame can be outstanding. Drop stale requests during a busy launch.
export function createGraphics(signal) {
  let worker, latest, surface
  const actor = { busy:false }, water = { busy:false }

  function fail(layer) {
    layer.failed = true
    layer.reject?.(new Error('Accelerated surface unavailable'))
    layer.reject = layer.resolve = undefined
    if (layer === water && surface) {
      surface.style.opacity = '0'
      water.output?.transferFromImageBitmap(null)
    }
    if (layer === actor) {
      latest?.close()
      latest = null
    }
    if (actor.failed && water.failed) {
      worker?.terminate()
      worker = undefined
    }
  }

  function stop() {
    fail(actor)
    fail(water)
  }
  signal.addEventListener('abort', stop, {once:true})

  function receive({data}) {
    const layer = data.name === 'actor' ? actor : water
    const { bitmap } = data
    layer.busy = false
    if (signal.aborted || layer.failed) {
      bitmap?.close()
      return
    }
    if (data.failed) return fail(layer)
    if (data.ready) {
      layer.resolve()
      layer.resolve = layer.reject = undefined
      return
    }
    if (layer === actor) {
      latest?.close()
      latest = bitmap
    } else {
      water.output.transferFromImageBitmap(bitmap)
      if (surface.style.opacity) surface.style.removeProperty('opacity')
    }
  }

  function setup(name,layer,source) {
    return new Promise((resolve,reject) => {
      signal.throwIfAborted()
      if (layer.failed || typeof OffscreenCanvas === 'undefined') throw new Error('No accelerated surface')
      if (!worker) {
        worker = new Worker(new URL('./gpu-worker.mjs',import.meta.url),{type:'module'})
        worker.onmessage = receive
        worker.onerror = event => { event.preventDefault(); stop() }
        worker.onmessageerror = stop
      }
      layer.resolve = resolve
      layer.reject = reject
      worker.postMessage({name,source},[source])
    })
  }

  return {
    async character() {
      if (typeof OffscreenCanvas === 'undefined' || typeof Worker === 'undefined') throw new Error('No accelerated surface')
      const response = await fetch(new URL('./maid.bin',import.meta.url), {signal})
      if (!response.ok) throw new Error('Cannot open the local character')
      await setup('actor',actor,await response.arrayBuffer())
      return pose => {
        if (actor.failed) return null
        if (!actor.busy) {
          actor.busy = true
          worker.postMessage({name:'actor',pose})
        }
        // undefined means the first pose is in flight. Keep the poster.
        return latest
      }
    },
    async ocean(canvas,image) {
      if (typeof OffscreenCanvas === 'undefined' || typeof Worker === 'undefined') throw new Error('No accelerated surface')
      surface = canvas
      surface.style.opacity = '0'
      water.output = canvas.getContext('bitmaprenderer')
      if (!water.output) throw new Error('No image transfer surface')
      const texture = await createImageBitmap(image)
      try {
        await setup('water',water,texture)
      } catch (error) {
        texture.close()
        throw error
      }
      return frame => {
        if (water.busy || water.failed) return
        water.busy = true
        worker.postMessage({name:'water',frame,width:canvas.width,height:canvas.height})
      }
    }
  }
}
