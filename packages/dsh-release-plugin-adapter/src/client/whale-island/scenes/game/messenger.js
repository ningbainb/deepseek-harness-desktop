import * as T from 'three'

// A folded sheet with two raised wingtips, a blue keel and a stamped seal.
// Its limited bank keeps the folds in the same back-to-front order.
function foldedLetter(){
  const positions=[],colors=[],color=new T.Color()
  function face(tint,a,b,c){
    positions.push(...a,...b,...c)
    color.set(tint)
    for(let i=0;i<3;i++)colors.push(color.r,color.g,color.b)
  }
  const along=(a,b,t)=>a.map((v,i)=>v+(b[i]-v)*t)
  const tip=[-1,.14,.34],far=[.86,.58,-.54],spine=[.39,.035,-.21]
  const keel=[.11,-.505,-.15],fold=[.41,-.063,-.06],near=[.885,-.53,.46]

  // The navy silhouette separates light paper from both sky and foliage.
  const rim=[-1.096,.139,.34],back=[.964,.64,-.54],base=[.435,.03,-.21]
  const bottom=[.10,-.58,-.15],edge=[.45,-.044,-.06],front=[.995,-.613,.46]
  face(0x163f73,rim,back,base)
  face(0x163f73,rim,base,bottom)
  face(0x163f73,rim,bottom,edge)
  face(0x163f73,rim,edge,front)

  const flap=along(far,spine,.66),stripe=along(far,spine,.87)
  face(0xfff9dc,tip,far,flap)
  face(0xfffefa,tip,flap,stripe)
  face(0x97caf2,tip,stripe,spine)
  face(0x3775c2,tip,spine,keel)
  face(0x165492,tip,keel,fold)
  face(0x67b5ed,tip,along(keel,fold,.57),fold)

  const ridge=along(fold,near,.25),hem=along(fold,near,.85)
  face(0xe1effc,tip,fold,ridge)
  face(0xfffdf0,tip,ridge,hem)
  face(0x95c9f2,tip,hem,near)
  const a=along(fold,tip,.13),b=along(near,tip,.13)
  const c=along(fold,tip,.21),d=along(near,tip,.21)
  face(0x437dc2,a,b,c)
  face(0x3971bd,c,b,d)

  // The seal lies on the far wing. Its bevel uses the same vertex colors
  // as the paper, so no decal texture or additional draw pass is needed.
  const seal=[.31,.283,-.204]
  const ring=(i,r)=>[seal[0]+Math.cos(i*Math.PI/5)*r,
    seal[1]+Math.sin(i*Math.PI/5)*r*.88,seal[2]-Math.sin(i*Math.PI/5)*r*.44]
  for(let i=0;i<10;i++){
    const u=ring(i,.165),v=ring(i+1,.165),s=ring(i,.126),t=ring(i+1,.126)
    face(i<5?0xf9ab36:0xb85618,u,v,s)
    face(i<5?0xf9ab36:0xb85618,s,v,t)
    face(i<5?0xffd052:0xff9c17,s,t,seal)
  }
  for(let i=0;i<4;i++){
    const ray=i*2.5
    face(0xfffee5,ring(ray,.114),ring(ray+1.25,.042),seal)
    face(0xfffee5,ring(ray,.114),seal,ring(ray-1.25,.042))
  }

  const shape=new T.BufferGeometry()
  shape.setAttribute('position',new T.Float32BufferAttribute(positions,3))
  shape.setAttribute('color',new T.Float32BufferAttribute(colors,3))
  const paper=new T.MeshBasicMaterial({
    vertexColors:true,side:T.DoubleSide,fog:false,transparent:true,depthTest:false,depthWrite:false,
  })
  // Draw in the foreground queue after the catch sparkles, including both
  // sides in one pass. The scene's renderer owns disposal.
  paper.forceSinglePass=true
  const plane=new T.Mesh(shape,paper)
  plane.name='Whale Island messenger'
  plane.frustumCulled=false
  plane.matrixAutoUpdate=false
  plane.renderOrder=30
  return plane
}

const duration=.54
export function messenger(scene){
  let plane,bank,elapsed=0,active=false
  function update(camera,dt,visible,reduced){
    if(!visible){
      if(plane)plane.visible=false
      active=false
      return
    }
    if(!plane){
      plane=foldedLetter()
      bank=new T.Matrix4()
      scene.add(plane)
    }
    if(!active)elapsed=dt>0?0:duration
    active=plane.visible=true
    elapsed=reduced?duration:elapsed+Math.max(0,dt)
    const away=Math.max(0,1-elapsed/duration)**3
    const glide=Math.sin(Math.PI*away)
    const hover=Math.max(0,elapsed-duration)*2.25
    const x=.46+.76*away
    const y=.38+.19*away-.115*glide+.0058*Math.sin(hover)
    bank.makeRotationFromEuler(plane.rotation.set(
      .18*glide+.026*Math.sin(hover*.7),-.14*away,.26*away-.075*glide+.018*Math.sin(hover*.9)
    ))

    // Camera-local coordinates at unit depth. Offset the depth axis along
    // the sightline to keep the fold centered on the HUD at any aspect/FOV.
    const projection=camera.projectionMatrix.elements
    const u=(x+projection[8])/projection[0],v=(y+projection[9])/projection[5]
    const size=.133/projection[5]
    plane.matrix.set(
      size,0,-u*size,u,
      0,size,-v*size,v,
      0,0,size,-1,
      0,0,0,1
    ).multiply(bank).premultiply(camera.matrixWorld)
    plane.matrixWorldNeedsUpdate=true
  }
  update.hideForPhoto=()=>{if(plane)plane.visible=false}
  return update
}
