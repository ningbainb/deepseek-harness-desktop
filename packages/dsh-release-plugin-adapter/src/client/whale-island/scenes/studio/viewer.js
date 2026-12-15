import {AnimationMixer, BufferAttribute, OrthographicCamera, Points, Scene, ShaderMaterial, SkeletonHelper, Vector3, WebGLRenderer} from 'three'
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js'
import {materials,gestures} from './render.js'
import {mount} from './ui.js'
import {palette,exportModel} from './tint.js'
import {portraits} from '../wardrobe.js'
import {ownRenderer} from '../graphics.js'
import {frameClock} from '../frame-clock.js'
import {cancelModel,closeScene,english,inactive,lifetime,on,onActivity,photo,post,record,requestModel,t} from '../bridge.js'

const $=s=>document.querySelector(s)
const clamp=(n,a,b)=>Math.max(a,Math.min(n,b))
if(english){
  document.title='Dafeiyu · Companion Studio'
  for(const el of document.querySelectorAll('[data-en]'))el.textContent=el.dataset.en
  for(const attr of ['title','aria-label']){
    for(const el of document.querySelectorAll('[data-en-'+attr+']'))el.setAttribute(attr,el.getAttribute('data-en-'+attr))
  }
}
const D=Math.PI/180
const state={
  yaw:0,pitch:0,zoom:1,dx:0,dy:0,bones:false,wire:false,light:true,outline:true,
  clip:'Idle',face:'auto',speed:1,playing:!matchMedia('(prefers-reduced-motion: reduce)').matches,
  style:'',duration:0,time:0,strength:1
}
const styles=Object.keys(portraits)
const canvas=$('canvas')
const status=$('#message')
const wardrobe=$('#wardrobe-message')
canvas.inert=true
const show=message=>{wardrobe.textContent=message}
function unavailable(){
  if(lifetime.aborted)return
  status.hidden=false
  status.textContent=t('无法加载工作室，请检查本地模型和硬件加速设置。','Check your local models and hardware acceleration.')
  post('error')
  closeScene()
}
on('result',({action,ok})=>{
  if(action==='download')show(ok?t('已请求保存文件','Download requested'):t('保存未完成，请重试。','Could not save. Please retry.'))
})
document.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&!event.isComposing&&!event.repeat&&!event.defaultPrevented){
    event.preventDefault()
    post('back')
  }
})
function dispose(root){
  const geometry=new Set(),skeletons=new Set()
  root.traverse(n=>{if(n.geometry)geometry.add(n.geometry); if(n.skeleton)skeletons.add(n.skeleton)})
  for(const g of geometry)g.dispose()
  for(const s of skeletons)s.dispose()
  root.removeFromParent()
}
async function start(){
  const renderer=new WebGLRenderer({canvas,alpha:true,antialias:false,powerPreference:'low-power',stencil:false})
  const scene=new Scene(), camera=new OrthographicCamera(-1,1,1,-1,.01,25)
  const compact=matchMedia('(max-width:640px)')
  const {paint,ink,wireBase,wireInk}=materials()
  renderer.info.autoReset=false
  const joints=new ShaderMaterial({
    transparent:true,depthTest:false,depthWrite:false,
    uniforms:{pointSize:{value:6}},
    vertexShader:'uniform float pointSize; void main(){gl_PointSize=pointSize;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader:'void main(){float r=length(gl_PointCoord-.5);if(r>.5)discard;gl_FragColor=vec4(mix(vec3(1.),vec3(.12,.33,.79),smoothstep(.2,.32,r)),1.-smoothstep(.39,.5,r));}'
  })

  ownRenderer(renderer,scene,[paint,ink,wireBase,wireInk,joints])
  const loader=new GLTFLoader()
  const center=new Vector3()
  const clock=frameClock()
  const fps=30
  let frames=0,requestID=0,token=0,width=0,height=0,ratio=0,resized=false,unit,ui,actor
  const swatches={}
  let lost=false, pending='', mounted=false, announced=false
  const active=()=>!inactive()&&!lost
  let showing=active()
  function ready(){
    if(mounted&&(frames||inactive())&&!lost&&!announced){announced=true;post('ready')}
  }
  function schedule(){
    if(!requestID&&active()&&actor) requestID=requestAnimationFrame(frame)
  }
  function refresh(){
    if(showing===active())return
    showing=active()
    cancelAnimationFrame(requestID)
    requestID=0
    clock.reset(performance.now())
    schedule()
  }
  onActivity(refresh)
  canvas.addEventListener('webglcontextlost',e=>{
    if(lifetime.aborted)return
    e.preventDefault()
    lost=true
    refresh()
    status.hidden=false
    status.textContent=t('3D 预览已中断，正在恢复。','Restoring the 3D preview.')
  })
  canvas.addEventListener('webglcontextrestored',()=>{
    lost=false
    if(actor)status.hidden=true
    refresh()
  })
  function tick(dt){
    const {mixer,face,auto,action}=actor
    const weights=face.morphTargetInfluences
    for(let i=0;i<weights.length;i++)weights[i]=auto[i]
    const blend=actor.blend
    if(blend){
      const u=Math.min(1,(blend.elapsed+=dt)/blend.duration)
      const ease=u*u*(3-2*u)
      for(const [track,weight] of blend.starts){
        track.setEffectiveWeight((1-ease)*weight+(track===action?ease:0))
        if(u===1&&track!==action)track.stop()
      }
      if(u===1)actor.blend=null
    }
    mixer.update(dt)
    state.time=action.time
    auto.set(weights)
    if(state.face!=='auto'){
      weights.fill(0)
      const slot=face.morphTargetDictionary[state.face]
      if(slot!=null)weights[slot]=state.strength
    }
  }
  function action(id,time=0,fade=true){
    const clip=actor.clips.find(c=>c.name===id)||actor.clips[0]
    const next=actor.mixer.clipAction(clip)
    const prev=actor.action
    if(prev&&prev!==next&&fade&&state.playing){
      // A second tap mid-fade starts from the pose on screen. Preserve each
      // playing action's weight and time, even when reversing the transition.
      const starts=actor.clips.map(c=>actor.mixer.existingAction(c))
        .filter(track=>track?.isRunning()).map(track=>[track,track.getEffectiveWeight()])
      const gait=name=>name==='Walk'||name==='Run'
      const match=gait(state.clip)&&gait(clip.name)
      if(!next.isRunning()){
        if(match&&time===0)time=prev.time/state.duration*clip.duration
        next.reset().setEffectiveWeight(0).play()
        next.time=clamp(time,0,Math.max(0,clip.duration-.00001))
        starts.push([next,0])
      }
      actor.blend={starts,duration:match ? .16 : .24,elapsed:0}
    }else{
      actor.blend=null
      actor.mixer.stopAllAction()
      next.reset().setEffectiveWeight(1).play()
      next.time=clamp(time,0,Math.max(0,clip.duration-.00001))
    }
    actor.action=next
    state.duration=clip.duration;state.clip=clip.name
    tick(0);ui?.sync();schedule()
  }
  function changeFace(id){
    state.face=(id==='neutral'||id in actor.face.morphTargetDictionary)?id:'auto'
    tick(0);ui?.sync();schedule()
  }
  function fitting(busy){
    $('#save').disabled=$('#snap').disabled=busy
    $('#looks').setAttribute('aria-busy',String(busy))
    post('fitting',{busy})
  }
  async function changeStyle(id){
    if(!styles.includes(id)) throw Error('Unknown outfit '+id)
    if(id===pending)return
    const ticket=++token
    if(pending)cancelModel(pending)
    if(actor&&id===state.style){
      pending=''
      show('')
      fitting(false)
      return
    }
    pending=id
    if(actor){
      show(t('正在换装','Changing outfit'))
      fitting(true)
    }
    let bytes,gltf
    try{
      const buffer=await requestModel(id)
      if(ticket!==token)return
      bytes=new Uint8Array(buffer)
      gltf=await loader.parseAsync(buffer,'')
      if(ticket!==token||lifetime.aborted){dispose(gltf.scene);return}
      if(!gltf.scene.getObjectByName('Body')?.skeleton||!gltf.scene.getObjectByName('Face')?.morphTargetDictionary||!gltf.animations.length)
        throw Error('Incomplete Studio model')
    }catch(error){
      if(ticket!==token)return
      pending=''
      if(!actor)throw error
      show(t('未能换装，已保留当前造型。','Could not change outfit. Your current look is unchanged.'))
      fitting(false)
      return
    }
    pending=''
    show('')
    const model=gltf.scene
    const body=model.getObjectByName('Body')
    const face=model.getObjectByName('Face')
    for(const node of [body,face]){
      node.material.dispose()
      node.material=paint
      node.frustumCulled=false
      const g=node.geometry
      // Part classes govern line weight and the painted shadow break. Only
      // one byte per vertex is required for the classification.
      const kind=new Uint8Array(g.attributes.position.count)
      for(const [offset,count,group,part] of node.userData.parts){
        let key=node===face?2:parseInt(group)
        if(key===4&&/reflection|spark|sheen|glint|ink|line|parting|side strand/i.test(part))key=21
        if(/glint|shine|facet/i.test(part))key=21
        if(part==='Back ink')key=21
        if(/Teal/.test(part))key=22
        if(/Alice band/.test(part))key=23
        if(/cuff|lining/i.test(part)&&key===16)key=24
        if(part==='Neck')key=25
        if(part==='Fluted hem')key=26
        if(part==='Cotton bib')key=27
        if(part==='Temple wave'||part==='Seafoam')key=28
        if(part==='Ocean spray')key=29
        if(/Stocking/.test(part))key=30
        if(/Silver|Sapphire|Mount/.test(part))key=31
        if(/Trinket|bead|star|petal|trimming|piping|filigree/i.test(part))key=32
        kind.fill(key,offset,offset+count)
      }
      g.setAttribute('kind',new BufferAttribute(kind,1))
    }
    const overlay=body.clone(false)
    overlay.name='Stroke'
    overlay.material=ink
    overlay.renderOrder=1
    const faceWire=face.clone(false)
    faceWire.name='FaceWire'
    faceWire.morphTargetInfluences=face.morphTargetInfluences
    faceWire.material=wireInk
    faceWire.renderOrder=1
    model.add(overlay,faceWire)
    if(actor){
      actor.mixer.stopAllAction()
      actor.mixer.uncacheRoot(actor.model)
      dispose(actor.model)
      actor.rig.removeFromParent();actor.rig.dispose()
    }
    const rig=new SkeletonHelper(model)
    rig.material.depthTest=false;rig.material.depthWrite=false;rig.material.transparent=true
    rig.renderOrder=8;rig.frustumCulled=false
    const colors=rig.geometry.attributes.color
    for(let i=0;i<colors.count;i++)colors.setXYZ(i,.02,i%2?.66:.18,1)
    // The helper updates its line ends on each bone pose. Share these positions.
    const markers=new Points(rig.geometry,joints)
    markers.renderOrder=9;markers.frustumCulled=false
    rig.add(markers)
    scene.add(model,rig)
    state.style=id
    const tints=palette(body,swatches[id]??={},schedule)
    actor={bytes,model,body,face,overlay,faceWire,rig,auto:new Float32Array(face.morphTargetInfluences),
      mixer:new AnimationMixer(model),clips:gltf.animations,tints}
    action(state.clip,state.time,false)
    changeFace(state.face)
    ui?.palette(tints)
    if(active()){
      cancelAnimationFrame(requestID)
      requestID=0
      draw()
      clock.reset(performance.now(),fps)
      if(state.playing)schedule()
    }
    status.hidden=!lost
    post('wear',{outfit:id})
    fitting(false)
  }
  function resize(){
    const w=Math.max(1,canvas.clientWidth),h=Math.max(1,canvas.clientHeight)
    const scale=Math.min(devicePixelRatio||1,1.5,Math.sqrt(1100000/(w*h)))
    if(w===width&&h===height&&scale===ratio)return
    width=w;height=h;ratio=scale;resized=true
    schedule()
  }
  function draw(){
    if(resized){
      renderer.setDrawingBufferSize(width,height,ratio)
      joints.uniforms.pointSize.value=ratio*clamp(Math.min(width,height)*.012,4,9)
      resized=false
    }
    const {body,face,overlay,faceWire,rig}=actor
    const a=state.yaw*D,b=state.pitch*D
    // The fixed orthographic frame includes the jump apex. Switching clips
    // keeps the soles at the same stage height, including during a cross-fade.
    const h=Math.max(30,height-(compact.matches?99:130))
    const w=width*.92
    unit=2.18/(Math.min(h,w/.77)*state.zoom)
    const hx=width*unit/2,hy=height*unit/2
    camera.left=-hx+state.dx;camera.right=hx+state.dx
    camera.top=hy+state.dy;camera.bottom=-hy+state.dy
    camera.updateProjectionMatrix()
    const cy=1.09
    camera.position.set(Math.sin(a)*Math.cos(b)*6,cy+Math.sin(b)*6,Math.cos(a)*Math.cos(b)*6)
    camera.lookAt(center.set(0,cy,0))
    ink.uniforms.weight.value=.0098
    paint.uniforms.line.value=state.outline?1:0
    paint.uniforms.amount.value=state.light?1:0
    renderer.info.reset()
    paint.uniforms.pitch.value=0
    body.material=face.material=state.wire?wireBase:paint
    overlay.material=state.wire?wireInk:ink;overlay.visible=state.wire||state.outline
    faceWire.visible=state.wire
    rig.visible=state.bones
    renderer.render(scene,camera)
    frames++
    ui?.time()
  }
  function frame(now){
    requestID=0
    if(!actor||!active())return
    const elapsed=clock.step(now,fps)
    if(elapsed===null){schedule();return}
    if(state.playing)tick(Math.min(.09,elapsed)*state.speed)
    draw();ready()
    if(state.playing)schedule()
  }
  function angle(yaw=0,pitch=0){
    Object.assign(state,{yaw,pitch,dx:0,dy:0,zoom:1})
    ui?.sync();schedule()
  }
  gestures(canvas,state,schedule,()=>({width,height,unit}),clamp,angle)

  const observer=new ResizeObserver(resize)
  observer.observe(canvas)
  window.addEventListener('resize',resize,{signal:lifetime})
  lifetime.addEventListener('abort',()=>observer.disconnect(),{once:true})
  resize()
  const api={styles,state,angle,style:changeStyle,clip:action,face:changeFace,
    play(value){
      // Seeking sends pause on each input. Do not reset the frame limit mid-drag.
      if(state.playing===!!value)return
      state.playing=!!value
      clock.reset(performance.now())
      ui?.sync();schedule()
    },
    seek(seconds){action(state.clip,seconds,false)},
    speed(value){state.speed=clamp(value,.05,3);ui?.sync()},
    strength(value){state.strength=clamp(value,0,1);tick(0);ui?.sync();schedule()},
    toggle(k){state[k]=!state[k];ui?.sync();schedule()},
    tint(){return actor.tints},
    save(){
      try{exportModel(actor.bytes.slice(),actor.body)}
      catch{show(t('模型导出失败，请重试。','Could not export the model.'))}
    },
    capture(){draw();photo(canvas,show)},
  }
  await changeStyle(styles.includes(record?.outfit)?record.outfit:styles[0])
  lifetime.throwIfAborted()
  ui=mount(api)
  ui.sync()
  ui.palette(actor.tints)
  ui.time()
  canvas.inert=false
  status.hidden=!lost
  mounted=true
  ready()
}
start().catch(unavailable)
