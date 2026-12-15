import { loadRig } from './rig.mjs'
import { createTide } from './tide.mjs'

// Offscreen WebGL keeps driver initialization and shader waits off the
// progress and input thread. The page terminates this worker on disposal.
const layers = new Map()
self.onmessage = async ({data}) => {
  const {name,source,pose,frame,width,height} = data
  try {
    if (source) {
      const actor = name === 'actor'
      const canvas = actor ? new OffscreenCanvas(320,400) : new OffscreenCanvas(1,1)
      canvas.addEventListener('webglcontextlost', () => self.postMessage({name,failed:true}), {once:true})
      const draw = actor ? await loadRig(canvas,source) : await createTide(canvas,source)
      layers.set(name,{canvas,draw})
      self.postMessage({name,ready:true})
      return
    }
    const {canvas,draw} = layers.get(name)
    if (frame) {
      if (canvas.width !== width) canvas.width = width
      if (canvas.height !== height) canvas.height = height
    }
    if (!draw(pose ?? frame)) throw new Error('Graphics context lost')
    const bitmap = canvas.transferToImageBitmap()
    self.postMessage({name,bitmap},[bitmap])
  } catch {
    self.postMessage({name,failed:true})
  } finally {
    source?.close?.()
  }
}
