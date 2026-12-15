import {BackSide, MeshBasicMaterial, ShaderMaterial} from 'three'
export function materials(){
// Primary pass. A cool penumbra and broad key light preserve the painted local colours.
const paint = new ShaderMaterial({
  vertexColors: true,
  uniforms: { amount: { value: 1 },line:{value:1},parts:{value:null},pitch:{value:0} },
  vertexShader: `
    #include <common>
    #include <morphtarget_pars_vertex>
    #include <skinning_pars_vertex>
    attribute float kind;
    varying float area;
    varying vec3 vn;
    varying vec3 pigment;
    void main() {
      pigment = color.rgb;
      area = kind;
      #include <beginnormal_vertex>
      #include <morphnormal_vertex>
      #include <skinbase_vertex>
      #include <skinnormal_vertex>
      #include <begin_vertex>
      #include <morphtarget_vertex>
      #include <skinning_vertex>
      vn = normalMatrix * objectNormal;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(transformed,1.);
    }
  `,
  fragmentShader: `
    varying vec3 vn;
    varying vec3 pigment;
    uniform float amount;
    uniform float line;
    uniform sampler2D parts;
    uniform float pitch;
    varying float area;
    float seam(vec2 p,float id) {
      ivec2 coord=ivec2(gl_FragCoord.xy+p);
      float side=floor(texelFetch(parts,coord,0).r*255.+.5);
      if(side==0. || side==id || side==21.)return 0.;
      if((id==3.&&side==4.)||(id==4.&&side==3.))return 0.;
      if(id==1. || side==1.)return 1.;
      if(id==8. || id==28. || id==29.)return .52;
      if(id==6.||id==23.||side==6.||side==23.)return .43;
      if(id==27.||id==26.||id==14.)return .34;
      if(id==24.||id==30.||id==17.)return .51;
      return .84;
    }
    float mark(float id) {
      if(id==2. || id==21. || id==32.)return 0.;
      float size=id==1.?.56:(id==4.?.40:(id>25.?.23:.35));
      float extent=max(1.,size*pitch);
      vec2 a=vec2(extent,0.);
      vec2 b=vec2(extent*.69);
      float axial=max(max(seam(a,id),seam(-a,id)),max(seam(a.yx,id),seam(-a.yx,id)));
      float diag=max(max(seam(b,id),seam(-b,id)),max(seam(vec2(b.x,-b.y),id),seam(vec2(-b.x,b.y),id)));
      float mid=max(max(seam(a*.57,id),seam(-a*.57,id)),max(seam(a.yx*.57,id),seam(-a.yx*.57,id)));
      return min(1.,.38*axial+.38*diag+.49*mid)*min(1.,size*pitch);
    }
    void main() {
      vec3 n = normalize(vn);
      // Soft cel shading. Large planes retain local colour. The narrow
      // terminator separates overlapping locks without metallic reflections.
      float L=dot(n,normalize(vec3(-.36,.75,.63)));
      float shade=1.-smoothstep(-.03,.12,L);
      float rim=1.-smoothstep(.015,.24,n.z);
      float deep=1.-smoothstep(-.48,-.1,L);
      vec3 navy=vec3(.005,.010,.057);
      vec3 rgb=pigment*mix(vec3(1.035,1.03,1.02),vec3(.83,.83,.96),shade);
      rgb*=1.-.055*deep;
      if(area<1.5 || abs(area-17.)<.3) {
        rgb=pigment*mix(vec3(1.01,1.,1.),vec3(1.,.979,.976),shade);
        rgb*=mix(vec3(1.),vec3(1.,.94,.95),deep);
      }else if(abs(area-2.)<.4||abs(area-21.)<.4){
        rgb=pigment;
      }else if((area>2.5&&area<5.5)||abs(area-8.)<.3||abs(area-28.5)<.9){
        float brightness=smoothstep(-.5,.98,L);
        vec3 wash=mix(vec3(.85,.85,.93),vec3(1.04,1.03,1.04),brightness);
        wash*=mix(vec3(1.),vec3(.77,.78,.87),shade);
        if(area>7.)wash*=mix(vec3(.78,.78,.9),vec3(1.06),smoothstep(.04,.12,L));
        rgb=pigment*wash;
        rgb=mix(rgb,navy,.28*rim*line);
      }else if(abs(area-7.)<.3) {
        rgb=pigment*(.97+.045*L);
      }else if(abs(area-6.)<.3 || abs(area-14.)<.3 || abs(area-26.5)<.9 || abs(area-24.)<.3 || abs(area-30.)<.3) {
        rgb=pigment*mix(vec3(1.04),vec3(.925,.925,1.02),shade);
      }
      rgb=mix(pigment,rgb,amount);
      if(pitch>0.){
        float id=floor(area+.5);
        float markOpacity=mark(id);
        vec3 localInk=id==27.||id==14.||id==6.||id==23.?vec3(.14,.15,.36):navy;
        rgb=mix(rgb,localInk,markOpacity);
      }else if(line>0. && abs(area-2.)>.3 && abs(area-21.)>.3){
        // The small models skip the mask. A soft grazing-angle accent
        // keeps the chin, curls and cuffs legible on a tiny stage.
        float brush=area<1.5?.24:(area<9.?.20:.155);
        float accent=1.-smoothstep(brush*.5,brush,n.z);
        rgb=mix(rgb,navy,accent*(area<5.?.86:.65));
      }
      gl_FragColor=vec4(rgb,1.);
      #include <colorspace_fragment>
    }
  `
})

// The expanded back faces reuse the same VBOs, index buffers and transforms.
const ink = new ShaderMaterial({
  side: BackSide,
  vertexColors:true,
  uniforms: { weight: { value: .006 } },
  vertexShader: `
    #include <common>
    #include <skinning_pars_vertex>
    attribute float kind;
    uniform float weight;
    void main() {
      #include <beginnormal_vertex>
      #include <skinbase_vertex>
      #include <skinnormal_vertex>
      #include <begin_vertex>
      #include <skinning_vertex>
      vec4 p = modelViewMatrix * vec4(transformed,1.);
      vec3 n = normalize(normalMatrix * objectNormal);
      float w=kind==21.?0.:kind==23.?.4:kind==8.?.68:kind==14.?.47:kind==6.?.64:kind==7.?.99:kind==17.?.61:kind==4.?.92:kind==24.?.65:kind==27.?.39:.82;
      p.xy += n.xy*weight*w;
      p.z -= weight*.38;
      gl_Position = projectionMatrix*p;
    }
  `,
  fragmentShader: `
    void main() {
      gl_FragColor = vec4(.005,.011,.060,1.);
      #include <colorspace_fragment>
    }
  `
})
const wireBase = new MeshBasicMaterial({color:0xd7e5ff,polygonOffset:true,polygonOffsetFactor:1,polygonOffsetUnits:2})
const wireInk = new MeshBasicMaterial({color:0x294475,wireframe:true})
return {paint,ink,wireBase,wireInk}
}
export function gestures(canvas,state,schedule,getDimensions,clamp,setAngle){
  function zoomAt(factor,x,y) {
    const {width,height,unit}=getDimensions()
    const updated = clamp(state.zoom*factor,.25,9)
    const box=canvas.getBoundingClientRect()
    x-=box.left
    y-=box.top
    const shift = unit*(1-state.zoom/updated)
    state.dx += (x-width*.5)*shift
    state.dy -= (y-height*.5)*shift
    state.zoom = updated
  }
  function pan(dx,dy) {
    const {unit}=getDimensions()
    state.dx -= dx*unit
    state.dy += dy*unit
  }
  function turn(dx,dy) {
    state.yaw = (state.yaw - dx)%360
    state.pitch = clamp(state.pitch+dy,-89.9,89.9)
  }
  const pointers = new Map()
  canvas.addEventListener('pointerdown', e=>{
    canvas.setPointerCapture(e.pointerId)
    pointers.set(e.pointerId,e)
    canvas.classList.add('drag')
  })
  canvas.addEventListener('pointermove',e=>{
    const prev = pointers.get(e.pointerId)
    if(!prev) return
    const dx=e.clientX-prev.clientX, dy=e.clientY-prev.clientY
    if(pointers.size===2){
      const other = [...pointers.values()].find(t=>t.pointerId!==e.pointerId)
      const dist = p=>Math.hypot(p.clientX-other.clientX,p.clientY-other.clientY)
      pan(dx*.5,dy*.5)
      if(dist(prev)>3) zoomAt(dist(e)/dist(prev),(e.clientX+other.clientX)*.5,(e.clientY+other.clientY)*.5)
    } else if(e.shiftKey || (e.buttons & 6)) {
      pan(dx,dy)
    } else {
      const {width,height}=getDimensions()
      const sensitivity=190/Math.min(width,height)
      turn(dx*sensitivity,dy*sensitivity)
    }
    pointers.set(e.pointerId,e)
    schedule()
  })
  function end(e) {
    pointers.delete(e.pointerId)
    if (!pointers.size) canvas.classList.remove('drag')
  }
  for (const type of ['pointerup','pointercancel','lostpointercapture']) canvas.addEventListener(type,end)
  canvas.oncontextmenu = e=>e.preventDefault()
  canvas.ondblclick = ()=>setAngle()
  canvas.addEventListener('wheel',e=>{
    e.preventDefault()
    zoomAt(Math.exp(-.0016*clamp(e.deltaY*(e.deltaMode?18:1),-300,300)),e.clientX,e.clientY)
    schedule()
  },{passive:false})
  canvas.addEventListener('keydown',e=>{
    if(e.ctrlKey||e.metaKey||e.altKey)return
    const box=canvas.getBoundingClientRect()
    const x=box.left+box.width/2,y=box.top+box.height/2
    if(e.key==='ArrowLeft') turn(10,0)
    else if(e.key==='ArrowRight') turn(-10,0)
    else if(e.key==='ArrowUp') turn(0,10)
    else if(e.key==='ArrowDown') turn(0,-10)
    else if(e.key==='+'||e.key==='=') zoomAt(1.15,x,y)
    else if(e.key==='-') zoomAt(1/1.15,x,y)
    else if(e.key==='Home') setAngle()
    else return
    e.preventDefault()
    schedule()
  })

}
