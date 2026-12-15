import {islandCoast as coast} from '../../../../core/island.ts'
export {coast}

export const clamp = (x,a=0,b=1)=>Math.max(a,Math.min(b,x))
export const tau=Math.PI*2
export function rng(seed=71932){
  const next=()=>{seed=Math.imul(seed,1664525)+1013904223|0; return (seed>>>0)/4294967296}
  next.state=()=>seed
  return next
}
export const smooth=v=>{v=clamp(v);return v*v*(3-2*v)}
export function roadDistance(cells,x,z){
  const list=cells.get(Math.floor(x/5)+Math.floor(z/5)*100)
  if(!list)return 9
  let d=81
  for(const [ax,az,dx,dz,f] of list){
    const u=x-ax,v=z-az,t=clamp((u*dx+v*dz)*f)
    d=Math.min(d,(u-dx*t)**2+(v-dz*t)**2)
  }
  return Math.sqrt(d)-.12*Math.sin(x*2+z)-.17*Math.sin(z*.8)
}

// Shared by the terrain worker and the time-sliced fallback.
export function* raster(size,span,cells){
  const data=new Uint8ClampedArray(size*size*4),random=rng(10)
  const mix=(a,b,t)=>a+(b-a)*t
  for(let iy=0,k=0;iy<size;iy++){
    for(let ix=0;ix<size;ix++,k+=4){
      let x=(ix/size-.5)*span,z=(iy/size-.5)*span
      const c=coast(x,z)
      if(c< -2)continue
      const p=(Math.sin(x*1.1+z*.33)+Math.cos(z*1.27)+Math.sin(z*2.7+x*1.6))*.33
      const tone=clamp(.57+.24*Math.sin(x*.34+z*.18)+.21*Math.cos(z*.49-x*.15)+.22*p+.08*Math.sin(7*x+3*z))
      const grain=(random()-.5)*7
      let a=smooth((roadDistance(cells,x,z)+p*.19+grain*.016-1.14)/.4)*smooth((c-3.9+p*.5)/1.6)
      let lavender=smooth((x-14)/11)*smooth((z-8)/13)
      let r=mix(244,mix(102+tone*81,132+tone*50,lavender),a)
      let g=mix(210+tone*12,183+tone*39-26*lavender,a)
      let b=mix(151+tone*15,84+tone*20+68*lavender,a)
      data[k]=r+grain;data[k+1]=g+grain;data[k+2]=b+grain;data[k+3]=255
    }
    if(iy%16===15)yield
  }
  return {data,seed:random.state()}
}
