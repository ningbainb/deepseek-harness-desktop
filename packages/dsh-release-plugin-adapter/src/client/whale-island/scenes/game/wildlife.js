import * as T from 'three'
import {rng,zone,ground,coast,distance,clamp,tau} from './terrain.js'
import {species,goldOpen} from './records.js'
import {createInsect} from './insects.js'
import {contact,moveContact} from './world.js'

export const reach=2.38
export function wildlife(scene,world,record){
  const bugs=[],random=rng(576)
  function place(id,x,z,r=.8,y=1.17){
    const {root,update}=createInsect(id),shade=contact(.37,.23),phase=random()*tau
    scene.add(root,shade)
    bugs.push({id,root,update,shade,x,z,r,y,phase,p:root.position,delay:0,active:false,dist:100})
  }
  place(0,-2.48,11.83,.26,1.53)
  place(1,2.6,10.4,.45,1.31)
  place(0,.42,6,.85,1.5)
  place(1,-3.72,2.1,.7,1.12)
  place(2,-26.63,25.37,.48,1.12)
  place(3,25.42,23.50,.45,1.46)
  place(4,22.48,-23.46,.47,1.32)
  place(5,-8.5,-8.35,.73,1.55)
  const ids=[[0,1],[4,0,4],[3,3,1],[2,2,0]]
  for(let count=0;count<500&&bugs.length<64;count++){
    const x=random()*92-46,z=random()*92-46,k=zone(x,z)
    if(coast(x,z)<5.2 || distance(x,z,0,11)<9||!world.clear(x,z,1.85)||bugs.some(b=>distance(x,z,b.x,b.z)<6.2))continue
    place(ids[k][Math.floor(random()*ids[k].length)],x,z,.74+random()*.58,.94+random()*.72)
  }
  function update(dt,t,player,cameraYaw,eco){
    let near=null, shortest=Infinity
    const unlocked=goldOpen(record)
    for(const b of bugs){
      b.delay=Math.max(0,b.delay-dt)
      b.active=!b.delay&&(b.id!==5||unlocked)
      const visible=b.active&&distance(b.x,b.z,player.x,player.z)<(eco?19:26)
      b.root.visible=visible;b.shade.visible=visible
      if(!visible){b.dist=100;continue}
      const u=t*(b.id===4?1.62:b.id===1?1.22:.86)+b.phase
      const x=b.x+Math.cos(u)*b.r,z=b.z+Math.sin(u*1.73)*.64*b.r
      const h=b.y+.17*Math.sin(2.6*u)+.08*Math.sin(1.1+1.5*u)
      b.p.set(x,ground(x,z)+h,z)
      b.root.rotation.set(.09*Math.sin(1.3*u),cameraYaw+.56*Math.sin(u),Math.cos(1.59*u)*.15,'YXZ')
      b.root.scale.setScalar(b.id===5?1.27:1)
      b.update(t+b.phase)
      moveContact(b.shade,x,z)
      b.dist=distance(x,z,player.x,player.z)
      if(b.dist<shortest){shortest=b.dist;near=b}
    }
    return near
  }
  return {bugs,update}
}

function pointMap(){
  const c=document.createElement('canvas');c.width=c.height=64
  const g=c.getContext('2d')
  g.fillStyle='white';g.beginPath();g.moveTo(32,1)
  for(const [x,y] of [[63,32],[32,63],[1,32],[32,1]])g.quadraticCurveTo(32,32,x,y)
  g.fill()
  const tex=new T.CanvasTexture(c)
  return tex
}
export function effects(scene){
  const max=180,p=new Float32Array(max*3),col=new Float32Array(max*3),size=new Float32Array(max)
  const geo=new T.BufferGeometry()
  const attr=(name,data,n=3)=>geo.setAttribute(name,new T.BufferAttribute(data,n).setUsage(T.DynamicDrawUsage))
  attr('position',p);attr('color',col);attr('size',size,1)
  const mesh=new T.Points(geo,new T.ShaderMaterial({
    vertexColors:true,transparent:true,depthWrite:false,
    uniforms:{tex:{value:pointMap()},factor:{value:500}},
    vertexShader:`attribute float size;varying vec3 tint;uniform float factor;
    void main(){vec4 v=modelViewMatrix*vec4(position,1.);gl_Position=projectionMatrix*v;
      gl_PointSize=clamp(factor*size/-v.z,1.,52.);tint=color;}`,
    fragmentShader:`uniform sampler2D tex;varying vec3 tint;
    void main(){gl_FragColor=vec4(tint,texture2D(tex,gl_PointCoord).a);
      #include <colorspace_fragment>
    }`
  }))
  mesh.frustumCulled=false;mesh.renderOrder=10;scene.add(mesh)
  const live=[],rnd=rng(516)
  function burst(pos,id){
    const n=id===5?45:22
    for(let i=0;i<n;i++){
      const a=rnd()*tau,s=1+rnd()*2.6
      live.push({x:pos.x,y:pos.y,z:pos.z,dx:Math.cos(a)*s,dz:Math.sin(a)*s,dy:1+rnd()*4,
        color:i%3===0?'#ffffff':i%3===1?'#fff277':species[id].color,d:.51+rnd()*.47,life:0})
    }
  }
  let used=0
  const tint=new T.Color()
  function add(x,y,z,r,c){
    if(r<.004||used===max)return
    p[used*3]=x;p[used*3+1]=y;p[used*3+2]=z
    size[used]=r;tint.set(c).toArray(col,used*3);used++
  }
  function update(dt,t,player,bugs,height,target=-1){
    used=0
    mesh.material.uniforms.factor.value=height
    for(let i=live.length-1;i>=0;i--){
      const a=live[i]
      a.life+=dt
      if(a.life>=a.d){live.splice(i,1);continue}
      a.x+=a.dx*dt;a.z+=a.dz*dt;a.dy-=8*dt;a.y+=a.dy*dt
      add(a.x,a.y,a.z,.26*(1-a.life/a.d),a.color)
    }
    for(const b of bugs)if(b.root.visible&&b.dist<13){
      const {x,y,z}=b.p
      // Reuse the same spark pool and draw call. When the insect is in
      // reach, the normal lock label takes over without extra scene text.
      if(b.id===target&&b.dist>reach){
        add(x,y+.78,z,.31,'#ffcf3b')
        add(x,y+1.06,z,.14,'#fffed0')
      }
      for(let i=0;i<(b.id===5?12:4);i++){
        let a=i*3.53+t*1.66+b.phase
        add(x+.55*Math.cos(a),y+.52*Math.sin(a*1.22),z+.42*Math.sin(a),.16*Math.max(0,Math.sin(a*2)),i%2?'#fffcb3':'#ffffff')
      }
    }
    for(let i=0;i<92;i++){
      const x=player.x+((i*7.17+Math.sin(.4*t+i)*.57-player.x)%22+33)%22-11
      const z=player.z+((i*17.84+Math.cos(.27*t+i)*.6-player.z)%22+33)%22-11
      add(x,2.93+1.6*Math.sin(.6*t+i),z,.08*Math.sin(t*1.5+i),'#fff6a1')
    }
    for(const a of Object.values(geo.attributes))a.needsUpdate=true
    geo.setDrawRange(0,used)
  }
  return {burst,update}
}
