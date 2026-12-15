import * as T from 'three'
import {timeSlice} from './prepare-ground.js'
import {ground, coast, road, zone, distance, clamp, buildings, ports, rng, tau} from './terrain.js'
import {buildLandmarks} from './landmarks.js'

const random = rng(772)
const pick = a=>a[Math.floor(random()*a.length)]
const scaled=(a,b)=>a+(b-a)*random()
const sin=Math.sin, cos=Math.cos
const unit = new T.Vector3(0,1,0), v=new T.Vector3(), vec=new T.Vector3()
const cube=new T.BoxGeometry(), rock=new T.DodecahedronGeometry(1,0), pebble=new T.IcosahedronGeometry(1), ball=new T.IcosahedronGeometry(1,1)
const stick=new T.CylinderGeometry(.72,1,1,7), cone=new T.ConeGeometry(1,1,9)
const color=new T.Color(),normal=new T.Matrix3(),pose=new T.Object3D()
const solid=new T.MeshLambertMaterial({vertexColors:true})
const unlit=new T.MeshBasicMaterial({vertexColors:true,side:T.DoubleSide})
// Batch static opaque geometry by spatial cell. The CPU never traverses the individual props in play.
class Batch {
  constructor(){this.pos=[];this.col=[];this.nor=[];this.idx=[]}
  append(geometry,matrix,tint,shade=0){
    const base=this.pos.length/3,{position,normal:n}=geometry.attributes,index=geometry.index
    color.set(tint)
    normal.getNormalMatrix(matrix)
    for(let i=0;i<position.count;i++){
      v.fromBufferAttribute(position,i)
      const light=1+shade*v.y
      v.applyMatrix4(matrix)
      this.pos.push(v.x,v.y,v.z)
      vec.fromBufferAttribute(n,i).applyNormalMatrix(normal)
      this.nor.push(vec.x,vec.y,vec.z)
      this.col.push(color.r*light,color.g*light,color.b*light)
    }
    for(let i=0;i<(index?index.count:position.count);i++)this.idx.push(base+(index?index.getX(i):i))
  }
  add(g,c,x,y,z,w,h=w,d=w,rz=0,ry=0,rx=0,shade=0){
    pose.position.set(x,y,z);pose.scale.set(w,h,d);pose.rotation.set(rx,ry,rz,'YXZ');pose.updateMatrix()
    this.append(g,pose.matrix,c,shade)
  }
  line(a,b,w,c,g=stick){
    v.set(...a);vec.set(...b)
    pose.position.copy(v).lerp(vec,.5)
    pose.scale.set(w,v.distanceTo(vec),w)
    pose.quaternion.setFromUnitVectors(unit,vec.sub(v).normalize())
    pose.updateMatrix();this.append(g,pose.matrix,c)
  }
  mesh(material=solid){
    const g=new T.BufferGeometry()
    g.setAttribute('position',new T.Float32BufferAttribute(this.pos,3))
    if(this.nor.length)g.setAttribute('normal',new T.Float32BufferAttribute(this.nor,3))
    g.setAttribute('color',new T.Float32BufferAttribute(this.col,3))
    g.setIndex(this.idx)
    return new T.Mesh(g,material)
  }
}
function ocean(scene){
  const mat=new T.ShaderMaterial({
    uniforms:{t:{value:0},hour:{value:0}},
    vertexShader:`varying vec3 pos;
      void main(){pos=position;gl_Position=projectionMatrix*viewMatrix*vec4(position,1.);}`,
    fragmentShader:`varying vec3 pos; uniform float t; uniform float hour;
      void main(){
        vec2 p=pos.xz;
        float a=atan(p.y,p.x);
        float d=length(p)-50.-sin(a*5.+.3)*3.-cos(a*8.+1.)*2.3-sin(a*13.)*1.3;
        vec3 sea=mix(vec3(.19,.86,.84),vec3(.025,.45,.83),smoothstep(-3.,22.,d));
        float ripple=sin(p.y*4.+sin(p.x*2.1+t)*.5+t*1.7)+.6*sin(p.y*11.+p.x*.9-t*1.3);
        float foam=smoothstep(1.34,1.55,ripple+.09*cos(p.x*3.+t));
        sea=mix(sea,vec3(.88,1.,1.),foam*.65+(.9-.9*smoothstep(-2.1,-1.5,d+ripple*.25)));
        vec3 horizon=vec3(.72,.92,1.);
        if(hour>.5){
          float shine=pow(max(dot(normalize((pos-cameraPosition).xz),vec2(.04,-.999)),0.),54.)*(.48+.24*ripple);
          if(hour<1.5){
            sea=mix(sea*vec3(.9,.7,.94),vec3(.94,.32,.50),.29)+vec3(1.,.65,.37)*shine;
            horizon=vec3(1.,.72,.54);
          }else{
            sea=sea*vec3(.23,.37,.63)+vec3(.45,.71,.92)*shine;
            horizon=vec3(.24,.4,.66);
          }
        }
        gl_FragColor=vec4(mix(sea,horizon,smoothstep(34.,105.,length(cameraPosition-pos))),1.);
      }`
  })
  const plane=new T.Mesh(new T.PlaneGeometry(340,340).rotateX(-Math.PI/2),mat)
  plane.renderOrder=3
  scene.add(plane)
  return (t,hour)=>{mat.uniforms.t.value=t;mat.uniforms.hour.value=hour}
}
function sky(scene){
  const dome=new T.Mesh(new T.SphereGeometry(180,32,16),new T.ShaderMaterial({
    side:T.BackSide,depthWrite:false,uniforms:{hour:{value:0}},
    vertexShader:`varying vec3 dir; void main(){dir=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader:`varying vec3 dir;uniform float hour;
      void main(){
        vec3 n=normalize(dir);
        float h=max(n.y,0.);
        vec3 sky=mix(vec3(.90,.978,1.),vec3(.32,.78,1.),smoothstep(-.04,.20,h));
        sky=mix(sky,vec3(.135,.48,.91),smoothstep(.13,.65,h));
        sky+=pow(max(dot(n,normalize(vec3(.62,.39,-1.))),.0),22.)*vec3(.26,.14,.03);
        if(hour>.5){
          float r=length(n-normalize(vec3(.042,.214,-1.)));
          if(hour<1.5){
            sky=mix(vec3(1.,.848,.59),vec3(1.,.54,.55),smoothstep(.01,.22,h));
            sky=mix(sky,vec3(.435,.37,.79),smoothstep(.17,.54,h));
            sky+=vec3(.22,.31,.15)*exp(-5.5*r);
            sky=mix(sky,vec3(1.,1.,.8),1.-smoothstep(.051,.053,r));
          }else{
            sky=mix(vec3(.36,.48,.76),vec3(.095,.16,.39),smoothstep(-.025,.35,h));
            sky=mix(sky,vec3(.047,.066,.204),smoothstep(.35,.75,h));
            sky+=vec3(.38,.49,.61)*exp(-9.*r);
            sky=mix(sky,vec3(.97,1.,1.),1.-smoothstep(.037,.039,r));
          }
        }
        gl_FragColor=vec4(sky,1.);
      }`
  }))
  dome.renderOrder=5;scene.add(dome)
  const clouds=new Batch(),far=new Batch()
  for(let i=0;i<37;i++){
    let a=i*2.4, x=cos(a)*86,z=sin(a)*86,y=scaled(8,37),s=scaled(.6,1.7)
    for(let j=-3;j<=3;j++){
      let r=(1-.15*Math.abs(j))*scaled(2.2,5)*s
      clouds.add(ball,0xffffff,x+sin(a)*j*2.45*s,y+r*.56,z-cos(a)*j*2.45*s, r*1.55,r,r*1.3,0,a,0,.14)
    }
    const k=scaled(67,96)
    let h=scaled(5,24)
    far.add(rock,pick([0x4fadc8,0x549ebf,0x8dc4da,0x7ccabc]),k*cos(a),-3,k*sin(a),scaled(9,25),h,scaled(8,16),scaled(-.4,.4),a,0,.55)
  }
  const cloudLayer=clouds.mesh(new T.MeshBasicMaterial({vertexColors:true,fog:false}))
  const distant=far.mesh(unlit.clone())
  scene.add(cloudLayer,distant)
  const stars=[],prng=rng(242)
  for(let i=0;i<2200;i++){
    const a=prng()*tau,y=prng()*.95+.04,r=Math.sqrt(1-y*y)
    stars.push(120*cos(a)*r,120*y,120*sin(a)*r)
  }
  const starGeometry=new T.BufferGeometry()
  starGeometry.setAttribute('position',new T.Float32BufferAttribute(stars,3))
  const starlight=new T.Points(starGeometry,new T.PointsMaterial({size:.29,color:0xfffee0,fog:false}))
  scene.add(starlight)
  // Striped hot-air balloon and gulls above the bay.
  const air=new Batch()
  for(let i=0;i<16;i++){
    const g=new T.SphereGeometry(1,3,12,i*tau/16,tau/16+.0001)
    air.add(g,i%2 ? 0xffead1 : 0xff6249,0,0,0,1.95,2.36,1.95)
  }
  air.add(new T.CylinderGeometry(1.37,.5,1.15,16),0xe84f41,0,-2.18,0,1)
  air.add(cube,0x995833,0,-3.94,0,.98,.71,.98)
  for(const i of [-1,1])for(const j of [-1,1]) air.line([i*.38,-2.73,j*.38],[i*.45,-3.65,j*.45],.038,0x67372c)
  const ballon=air.mesh()
  scene.add(ballon)
  const gulls=new Batch()
  for(let i=0;i<10;i++){
    let x=random()*18-10,y=random()*3+7,z=-random()*5-15
    for(let s of [-1,1]){
      gulls.line([x,y,z],[x+s*.33,y+.15,z],.056,0xffffff)
      gulls.line([x+s*.33,y+.15,z],[x+s*.62,y+.10,z+.09],.04,0xffffff)
    }
  }
  const birds=gulls.mesh(unlit);scene.add(birds)
  return (t,camera,hour)=>{
    dome.position.copy(camera.position);cloudLayer.position.copy(camera.position)
    dome.material.uniforms.hour.value=hour
    cloudLayer.material.color.set([0xffffff,0xffc399,0x44518b][hour])
    distant.material.color.set([0xffffff,0xd27caa,0x4c4c9c][hour])
    starlight.visible=hour===2;starlight.position.copy(camera.position)
    birds.visible=hour!==2
    cloudLayer.rotation.y=t*.002
    ballon.position.set(10+sin(t*.06)*3,12+sin(t*.65)*.37,-29+cos(t*.06)*3)
    ballon.rotation.z=.08*sin(t*.55)
    birds.rotation.y=t*.04;birds.position.y=sin(.63*t)*.44
  }
}
function shadeTexture(){
  const c=document.createElement('canvas');c.width=c.height=96
  const ctx=c.getContext('2d'),g=ctx.createRadialGradient(48,48,2,48,48,48)
  g.addColorStop(0,'rgba(19,27,65,.54)');g.addColorStop(.66,'rgba(38,42,77,.34)');g.addColorStop(1,'rgba(31,55,87,0)')
  ctx.fillStyle=g;ctx.fillRect(0,0,96,96)
  const tex=new T.CanvasTexture(c);tex.colorSpace=T.SRGBColorSpace;return tex
}
const blobGeom=new T.PlaneGeometry(2,2).rotateX(-Math.PI/2)
const blobMat=new T.MeshBasicMaterial({map:shadeTexture(), transparent:true, depthWrite:false, polygonOffset:true,polygonOffsetFactor:-1, polygonOffsetUnits:-1})
export function contact(x=.65,z=.46){
  const m=new T.Mesh(blobGeom,blobMat);m.scale.set(x,1,z);return m
}
export function moveContact(mesh,x,z){
  mesh.position.set(x,ground(x,z)+.038,z)
  mesh.rotation.set(Math.atan((ground(x,z-.38)-ground(x,z+.38))/.76),0,Math.atan((ground(x+.38,z)-ground(x-.38,z))/.76))
}

export async function buildWorld(scene,land){
  const release=timeSlice()
  scene.background=new T.Color(0xacdeff)
  scene.fog=new T.FogExp2(0xc7edfc,.0172)
  const skyLight=new T.HemisphereLight(0xfffaff,0xbfd7ff,1.95)
  scene.add(skyLight)
  const sun=new T.DirectionalLight(0xffe6c4,2.05)
  sun.position.set(-8,15,6); scene.add(sun)
  const skyTick=sky(scene),seaTick=ocean(scene)
  const {shadow}=land
  await release()
  scene.add(land.mesh)
  const props=new Map(), trees=[], obstacles=[],detail=[]
  function batch(x,z){
    const k=Math.floor(x/21)+Math.floor(z/21)*100
    if(!props.has(k)) props.set(k,new Batch())
    return props.get(k)
  }
  function add(group){
    group.updateMatrixWorld(true)
    group.traverse(o=>{
      if(!o.isMesh)return
      const e=o.matrixWorld.elements
      batch(e[12],e[14]).append(o.geometry,o.matrixWorld,o.material.color)
    })
  }
  const block=(x,z,r)=>obstacles.push([x,z,r])
  const landmark=buildLandmarks({THREE:T,add,block,ground,shadow})
  scene.add(landmark.dynamic)
  await release()
  function clear(x,z,r=0){
    return obstacles.every(([a,b,d])=>(x-a)**2+(z-b)**2>(d+r)**2)
  }
  function tree(x,z,s=1,kind='leaf'){
    const b=batch(x,z),y=ground(x,z)
    const trunk=pick([0x8a5335,0x985933,0x8e5941])
    const leafsets={leaf:[0x549737,0x70b83c,0x96cc3f,0xb5d74d],mint:[0x228d61,0x41ad64,0x68c966,0x97d875],pink:[0xe37b89,0xff9faa,0xffbdc1,0xffd3cb],gold:[0xec8340,0xfaac3b,0xffc941,0xffdc55]}
    block(x,z,.33*s);trees.push([x,z,1.5*s])
    b.add(stick,trunk,x,y+1.44*s,z,.26*s,3.2*s,.26*s,.04)
    shadow(x+.86*s,z-.52*s,2.58*s,1.9*s,.32)
    shadow(x,z,.87*s,.67*s,.38)
    if(kind==='pine'){
      for(let j=0;j<3;j++)b.add(cone,[0x177e66,0x24996a,0x46ad69][j],x,y+(2.28+j*1.18)*s,z,(1.6-.29*j)*s,2.88*s,(1.6-.29*j)*s,0,j,0,.64)
      return
    }
    const colors=leafsets[kind]
    for(let j=0;j<6;j++){
      const a=j*2.4,x1=x+cos(a)*s*1.13,z1=z+sin(a)*s*1.12,h=y+(j===5?4.46:2.94+j*.22)*s
      if(j<3)b.line([x,y+1.39*s,z],[x1,h,z1],.13*s,trunk)
      const r=(j===5?1.59:scaled(.97,1.44))*s
      b.add(j===5?ball:rock,colors[j===5?3:j<2?0:Math.floor(j/2)],j===5?x:x1,h,j===5?z:z1,r,r*.87,r,.19,a,0,.44)
      if(j<5&&random()<.5)b.add(pebble,kind==='pink'?0xfff7da:0xff7037,x1+cos(a)*r*.89,h-.45*r,z1+sin(a)*r*.89,s*.16)
    }
  }
  tree(8.5,3.25,1.12,'leaf');tree(-8.6,4,1.06,'mint');tree(-11,3,.84,'leaf')
  tree(-2.9,-14,.86,'leaf');tree(12,-6,1.16,'mint');tree(8,12,.95,'pink')
  for(let i=0;i<240;i++){
    if(i%32===0)await release()
    const x=scaled(-50,50),z=scaled(-50,50),k=zone(x,z)
    if(coast(x,z)<6.6 || road(x,z)<3.05 || !clear(x,z,3.55) || (Math.abs(x)<10&&z>-20&&z<17) || ports.some(([,a,b])=>distance(x,z,a,b)<6))continue
    tree(x,z,scaled(.65,1.24), pick([['mint','leaf','leaf','leaf'],['pine','pine','mint'],['pink','pink','mint'],['gold','leaf','gold']][k]))
  }
  function bush(x,z,s){
    const y=ground(x,z),b=batch(x,z)
    shadow(x,z,s*1.3,s,.32)
    for(let i=-1;i<2;i++)b.add(rock,[0x489651,0x63ad3c,0x98c83c][i+1],x+s*i*.49,y+s*(i===0?.44:.26),z+i*.23*s,.59*s,.52*s,.61*s,.3,i,0,.58)
  }
  for(let i=0;i<360;i++){
    if(i%64===0)await release()
    let x=scaled(-51,51),z=scaled(-51,51),y=ground(x,z),s=scaled(.36,1.21)
    if(coast(x,z)<.6||road(x,z)<2.2||!clear(x,z,1.3)||distance(x,z,0,10)<5)continue
    if(random()<.66&&coast(x,z)>6)bush(x,z,s)
    else{
      const b=batch(x,z)
      b.add(rock,pick([0xb1a696,0x999fa3,0x8f969c,0x879397]),x,y,z,s*.83,s*.65,s*.73,.17,x,.05,.37)
      shadow(x,z,s*1.1,s,.27)
      if(s>.78)block(x,z,.51*s)
    }
  }
  // Hand-painted tufts and wildflowers, grouped by distance for grass culling.
  const patches=new Map()
  function petal(b,x,y,z,dx,dz,w,h,tint,tilt=0){
    const n=b.pos.length/3
    b.pos.push(x-w*dz,y,z+w*dx, x+w*dz,y,z-w*dx, x+dx*tilt,y+h,z+dz*tilt)
    b.idx.push(n,n+1,n+2);color.set(tint)
    for(let i=0;i<3;i++){
      const a=i===2?1.17:.82
      b.col.push(color.r*a,color.g*a,color.b*a)
    }
  }
  function field(x,z){
    const k=Math.floor(x/12)+Math.floor(z/12)*100
    if(!patches.has(k))patches.set(k,new Batch())
    return patches.get(k)
  }
  for(let i=0;i<14500;i++){
    if(i%512===0)await release()
    const x=scaled(-49,49),z=scaled(-49,49)
    if(coast(x,z)<5||road(x,z)<1.31)continue
    const b=field(x,z),y=ground(x,z),h=scaled(.085,.32),a=scaled(0,6)
    let grass=pick([0x6aab3c,0x86bf42,0xb8d74d,0x96ca46,0xd1e557])
    for(let j=0;j<4;j++){
      const dx=cos(a+2.4*j),dz=sin(a+2.4*j)
      petal(b,x+.04*dx,y-.045,z+.04*dz,dx,dz,.16*h,scaled(.65,1.22)*h,grass,h*.5)
    }
  }
  function flower(x,z,s,tint){
    const y=ground(x,z),b=field(x,z),h=.28*s,a=random()*6.28
    petal(b,x,y-.05,z,cos(a),sin(a),.026*s,h+.072,0x63973e,.02*s)
    petal(b,x,y+.05,z,-sin(a),cos(a),.044*s,h*.51,0x67aa3b,.14*s)
    const n=b.pos.length/3
    color.set(0xffac24)
    b.pos.push(x,y+h+.017*s,z);b.col.push(color.r,color.g,color.b)
    for(let j=0;j<10;j++){
      const angle=j*tau/10+a,dx=cos(angle),dz=sin(angle),r=(j%2?.108:.052)*s
      b.pos.push(x+r*dx,y+h+r*(.36-.79*dz),z+r*dz)
      color.set(tint);b.col.push(color.r,color.g,color.b)
      b.idx.push(n,n+1+j,n+1+((j+1)%10))
    }
  }
  for(let i=0;i<1100;i++){
    if(i%64===0)await release()
    const x=scaled(-47,47),z=scaled(-47,47)
    if(coast(x,z)<6||road(x,z)<1.4)continue
    const k=zone(x,z),tint=pick([[0xfffdf1,0xffdc3d,0xff754f,0xfffcf0,0xff8a96],[0x58cfff,0xfffcdb,0xffcf3b],[0xa781ff,0xfff3fb,0xff86b3],[0xfc7259,0xffae2c,0xfff8e5]][k])
    for(let j=0;j<7;j++){
      const a=x+scaled(-1,1),b=z+scaled(-1,1)
      if(road(a,b)>1.38)flower(a,b,scaled(.61,1.55),tint)
    }
  }
  for(let i=0;i<180;i++){
    const x=scaled(1.79,6)*(i%2?1:-1),z=scaled(3,13)
    if(road(x,z)>1.55)flower(x,z,scaled(.9,1.7),pick([0xfffeea,0xffb82e,0xff8154,0xfff9dc]))
  }
  for(const b of patches.values()){
    const m=b.mesh(unlit);m.geometry.computeBoundingSphere()
    scene.add(m);detail.push(m)
  }
  await release()
  for(const b of props.values())scene.add(b.mesh())
  let previousLight=-1
  return {obstacles,clear,trees,land,update(t,camera,eco,hour=0){
    if(hour!==previousLight){
      previousLight=hour
      scene.fog.color.set([0xc7edfc,0xffb297,0x44588d][hour])
      skyLight.color.set([0xfffaff,0xffdae0,0x9cbaff][hour])
      skyLight.groundColor.set([0xbfd7ff,0xdcb9ec,0x8783bc][hour])
      skyLight.intensity=[1.95,1.73,1.42][hour]
      sun.color.set([0xffe6c4,0xffad6c,0x8cb3ff][hour])
      sun.intensity=[2.05,2.61,1.25][hour]
      sun.position.set(-8,[15,7,13][hour],6)
      land.mesh.material.color.set([0xffffff,0xffc9b8,0x6283c9][hour])
      unlit.color.set([0xffffff,0xffbaa4,0x7398df][hour])
    }
    skyTick(t,camera,hour);seaTick(t,hour);landmark.update(t)
    for(const m of detail){
      const {center,radius}=m.geometry.boundingSphere
      m.visible=camera.position.distanceToSquared(center)<((eco?23:34)+radius)**2
    }
  }}
}
