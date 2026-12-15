import {raster} from './surface.js'
import {lifetime} from '../bridge.js'

// Bound uninterrupted work on the render thread during island creation.
// Do not impose a frame delay for chunks that finish within budget.
export function timeSlice(){
  let mark=performance.now()
  return async()=>{
    lifetime.throwIfAborted()
    if(performance.now()-mark<6)return
    if(globalThis.scheduler?.yield)await globalThis.scheduler.yield()
    else await new Promise(resolve=>setTimeout(resolve,0))
    lifetime.throwIfAborted()
    mark=performance.now()
  }
}

export function prepareGround(size,span,cells){
  lifetime.throwIfAborted()
  const sliced=async()=>{
    const job=raster(size,span,cells)
    const release=timeSlice()
    while(true){
      const chunk=job.next()
      if(chunk.done)return chunk.value
      await release()
    }
  }
  if(typeof Worker==='undefined')return sliced()
  return new Promise((resolve,reject)=>{
    let url,worker,timer,done=false
    function dispose(){
      if(done)return
      done=true
      clearTimeout(timer)
      lifetime.removeEventListener('abort',cancel)
      worker?.terminate()
      if(url)URL.revokeObjectURL(url)
    }
    function cancel(){
      dispose()
      reject(lifetime.reason)
    }
    function recover(){
      if(done)return
      dispose()
      sliced().then(resolve,reject)
    }
    try{
      url=URL.createObjectURL(new Blob([__TERRAIN_WORKER__],{type:'text/javascript'}))
      worker=new Worker(url)
      lifetime.addEventListener('abort',cancel,{once:true})
      worker.onerror=evt=>{evt.preventDefault();recover()}
      worker.onmessageerror=recover
      worker.onmessage=({data})=>{
        if(done)return
        if(!(data?.data instanceof Uint8ClampedArray)||data.data.byteLength!==size*size*4||!Number.isInteger(data.seed))return recover()
        dispose()
        resolve(data)
      }
      timer=setTimeout(recover,8000)
      worker.postMessage({size,span,cells})
    }catch{recover()}
  })
}
