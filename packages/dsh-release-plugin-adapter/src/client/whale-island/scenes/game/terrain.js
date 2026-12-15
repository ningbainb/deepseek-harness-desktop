import * as T from 'three'
import {t} from '../bridge.js'
import {clamp,coast,rng,smooth,tau,roadDistance} from './surface.js'
import {prepareGround,timeSlice} from './prepare-ground.js'
export {clamp,coast,rng,tau}

export const distance=(x,z,a,b)=>Math.hypot(x-a,z-b)
export const ports=[
  [t('风车花田','Windmill'),-.65,12], [t('记忆灯塔','Lighthouse'),24,-23], [t('星轨天文台','Observatory'),24,24], [t('插件集市','Market'),-25,25]
]
export const buildings=[[-9,-13,3.3],[-17,-15,3],[27,-29,2.7],[29,21,3.9],[-30,22,3.7]]
export function zone(x,z){
  return x>11 ? (z<0?1:2) : z>15 && x<-6 ? 3 : 0
}
export function ground(x,z){
  const c=coast(x,z)
  if(c<0) return -.35+.3*c
  const m =Math.sin(x*.17+z*.10)*.55+Math.sin(z*.26-x*.09)*.30+
    .4*Math.cos(x*.27+z*.09)+1.2*Math.cos(z*.106+x*.03)
  let y=1.38+smooth((Math.sqrt(x*x+z*z)-9)/17)*m*.72+.08*Math.cos(x*.5-z*.4)
  for (let i=0;i<buildings.length;i++){
    const [a,b,r]=buildings[i], d=(x-a)**2+(z-b)**2
    if(d<(r+5)**2) y=T.MathUtils.lerp([1.52,1.52,2.1,2.22,1.5][i],y,smooth((Math.sqrt(d)-r-1)/4))
  }
  return -.35+smooth(c/8)*(y+.35)
}
const roads=[
  [[-10,-13],[-8,-8],[-3.8,-5],[.15,1],[0,8],[-2,15],[-12,20],[-21,24],[-30,25],[-37,23]],
  [[-17,-15],[-15,-10],[-9,-9],[-2,-15],[9,-21],[18,-23],[26,-24],[27,-29]],
  [[0,3],[7,2],[11,4],[15,12],[25,18],[27,22],[24,27],[13,31],[4,29],[-3,24],[-11,20]],
  [[10,3],[15,-3],[19,-11],[19,-22]],
]
const paths=roads.flatMap(line=>{
  const curve=new T.CatmullRomCurve3(line.map(([x,z])=>new T.Vector3(x,0,z)))
  const pts=curve.getPoints(line.length*4)
  return pts.slice(1).map((p,i)=>{
    const x=pts[i].x,z=pts[i].z, dx=p.x-x,dz=p.z-z
    return [x,z,dx,dz,1/(dx*dx+dz*dz)]
  })
})
const cells=new Map()
for(const seg of paths){
  const [x,z,dx,dz]=seg
  for(let a=Math.floor((Math.min(x,x+dx)-4)/5);a<=Math.floor((Math.max(x,x+dx)+4)/5);a++)
    for(let b=Math.floor((Math.min(z,z+dz)-4)/5);b<=Math.floor((Math.max(z,z+dz)+4)/5);b++){
      const k=a+b*100
      if(!cells.has(k)) cells.set(k,[])
      cells.get(k).push(seg)
    }
}
export const road=(x,z)=>roadDistance(cells,x,z)

// One baked albedo map supplies mottled turf, coast, walking paths and contact shade.
export function landscape(){
  const size=1536, span=120
  const canvas=document.createElement('canvas')
  canvas.width=canvas.height=size
  const ctx=canvas.getContext('2d')
  const toUV=x=>(x/span+.5)*size
  const jobs=[]
  let painted=false
  const ready=prepareGround(size,span,cells).then(async({data,seed})=>{
    const release=timeSlice()
    ctx.putImageData(new ImageData(data,size,size),0,0)
    const random=rng(seed)
    // Tiny ground markings remain visible from close up without additional geometry.
    ctx.setTransform(size/span,0,0,size/span,size/2,size/2)
    for(let i=0;i<14500;i++){
      if(i%512===0)await release()
      const x=random()*106-53,z=random()*106-53, r=.025+random()**2*.18
      ctx.fillStyle=random()<.6?'#fff9c645':'#5c69241e'
      ctx.beginPath();ctx.ellipse(x,z,r,r*(.35+.3*random()),random()*3.14,0,tau);ctx.fill()
    }
    painted=true
    for(const args of jobs)shadow(...args)
    jobs.length=0
    tex.needsUpdate=true
  })
  function shadow(x,z,rx,rz,opacity=.28){
    if(!painted){jobs.push([x,z,rx,rz,opacity]);return}
    ctx.save();ctx.translate(x,z);ctx.scale(rx,rz)
    const gr=ctx.createRadialGradient(0,0,0,0,0,1)
    gr.addColorStop(0,'rgba(32,64,84,'+opacity+')')
    gr.addColorStop(.7,'rgba(33,73,94,'+(opacity*.74)+')')
    gr.addColorStop(1,'rgba(43,68,111,0)')
    ctx.fillStyle=gr;ctx.fillRect(-1,-1,2,2);ctx.restore()
  }
  const tex=new T.CanvasTexture(canvas)
  tex.colorSpace=T.SRGBColorSpace; tex.anisotropy=4;tex.flipY=false
  const seg=168
  const geom=new T.PlaneGeometry(span,span,seg,seg).rotateX(-Math.PI/2)
  const {position,uv}=geom.attributes
  const col=[]
  for(let i=0;i<position.count;i++){
    let x=position.getX(i),z=position.getZ(i)
    position.setY(i,ground(x,z))
    uv.setXY(i,x/span+.5,z/span+.5)
    const light=clamp(1+(.65*(ground(x-.4,z+.2)-ground(x+.4,z-.2))),.6,1.17)
    col.push(light,light,light)
  }
  geom.setAttribute('color',new T.Float32BufferAttribute(col,3))
  const mesh=new T.Mesh(geom,new T.MeshBasicMaterial({map:tex,vertexColors:true}))
  return {mesh,shadow,canvas,toUV,ready}
}
