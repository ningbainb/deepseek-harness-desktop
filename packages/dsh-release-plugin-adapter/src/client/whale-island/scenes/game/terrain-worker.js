import {raster} from './surface.js'

self.onmessage=({data:{size,span,cells}})=>{
  const job=raster(size,span,cells)
  let chunk
  do { chunk=job.next() } while (!chunk.done)
  self.postMessage(chunk.value,[chunk.value.data.buffer])
}
