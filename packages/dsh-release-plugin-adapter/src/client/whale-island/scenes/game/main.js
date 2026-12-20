import * as T from 'three'
import {ownRenderer} from '../graphics.js'
import {frameClock} from '../frame-clock.js'
import {closeScene, inactive, lifetime, onActivity, photo, post, t} from '../bridge.js'
import {buildWorld,contact,moveContact} from './world.js'
import {createHero} from './hero.js'
import {wildlife,effects,reach} from './wildlife.js'
import {ports,ground,clamp,coast,distance,landscape} from './terrain.js'
import {species,readRecord,saveRecord,goldOpen,kinds,unlocks,outfits} from './records.js'
import {createHud} from './hud.js'
import {messenger} from './messenger.js'
import {arrivalPoint,rememberView} from './location.js'
import {soundscape} from './sound.js'

const byId=id=>document.getElementById(id)
const canvas=byId('stage')
const title=t('鲸屿捉虫记','Whale Island')
document.title=title
canvas.setAttribute('aria-label',t('鲸屿自由探索，按 WASD 移动、E 挥网','Explore Whale Island. WASD to move, E to catch.'))
byId('loading').querySelector('b').textContent=title
byId('loading').querySelector('span').textContent=t('大肥鱼正在准备捕虫网','Getting the butterfly net ready')
const damp=(n,target,s,dt)=>T.MathUtils.lerp(n,target,1-Math.exp(-dt*s))
const angle=(n,target,s,dt)=>n+Math.atan2(Math.sin(target-n),Math.cos(target-n))*(1-Math.exp(-dt*s))
const project=new T.Vector3()
function fail(message){
  byId('loading').hidden=false
  byId('loading').innerHTML='<b>'+title+'</b><span></span>'
  byId('loading').lastChild.textContent=message
}
async function main(){
  const record=readRecord(),sound=soundscape()
  lifetime.addEventListener('abort',sound.dispose,{once:true})
  if(!record.sound)sound.toggle(false)
  await new Promise(resolve=>requestAnimationFrame(()=>setTimeout(resolve,0)))
  lifetime.throwIfAborted()
  const renderer=new T.WebGLRenderer({canvas,antialias:true,alpha:false,powerPreference:'low-power'})
  const scene=new T.Scene(),camera=new T.PerspectiveCamera(53,1,.09,240)
  ownRenderer(renderer,scene)
  // Start all three jobs before waiting. Rasterization has its own worker,
  // and scene construction yields to input, model transfer and parent messages.
  const pending=createHero(record.outfit)
  const land=landscape()
  const [initial,world]=await Promise.all([pending,buildWorld(scene,land),land.ready])
  lifetime.throwIfAborted()
  let hero=initial
  const wildlifeSystem=wildlife(scene,world,record),{bugs}=wildlifeSystem,fx=effects(scene)
  const shade=contact(.68,.47)
  scene.add(hero.root,shade)
  const arrival=arrivalPoint(world)
  const player={x:arrival?.x??ports[0][1],z:arrival?.z??ports[0][2],y:0,facing:arrival?.facing??.12,jump:0,vx:0,vz:0}
  const keys=new Set(),pad={x:0,y:0,id:null}
  const obstacleList=[...world.obstacles.filter(o=>o[2]>.84),...world.trees]
  let yaw=arrival?.yaw??0,tilt=arrival?.tilt??.069,zoom=arrival?.zoom??6.13,heading=player.facing,nearest=null
  rememberView(player,()=>({yaw,tilt,zoom}))
  let swing=null,cheer=0,combo=0,lastCatch=-10,sim=0,activeAt=0
  let drag=null,busy=false,paused=false,contextLost=false,hidden=inactive()
  const clock=frameClock()
  const frameRate=idle=>idle?(record.eco?12:24):record.eco?30:60
  let viewport,request=0,sleep=0,camBase=ground(player.x,player.z),camTilt=tilt,camDist=zoom,freeLook=!!arrival
  let preferred=null
  const actions={
    player,bugs,get yaw(){return yaw},trial:null,result:null,
    swing:tryCatch,jump,start,end,warp,pause,wear,setting
  }
  const hud=createHud(world,record,actions)
  const letter=messenger(scene)
  const reduced=matchMedia('(prefers-reduced-motion: reduce)')
  let delivering=false
  document.body.append(byId('toast'))
  function save(){saveRecord(record)}
  function wake(){
    // A new key or gesture must not move the player for time spent idle.
    if(sim-activeAt>5&&!actions.trial)clock.reset(performance.now())
    activeAt=sim
    if(!hidden&&!paused&&sleep){clearTimeout(sleep);sleep=0;request=requestAnimationFrame(frame)}
  }
  function resize(){
    const w=Math.max(1,innerWidth),h=Math.max(1,innerHeight)
    const maxPixels=record.eco?2073600:4147200
    const ratio=Math.min(devicePixelRatio||1,record.eco?1.4:2,Math.sqrt(maxPixels/(w*h)))
    if(viewport?.w===w&&viewport.h===h&&viewport.ratio===ratio)return
    viewport={w,h,ratio,pixels:Math.floor(h*ratio),dirty:true}
    camera.aspect=w/h
    camera.fov=53+clamp((1.08-w/h)*37,0,20)
    camera.updateProjectionMatrix()
    if(paused&&!hidden)draw()
    wake()
  }
  function draw(){
    // Resizing clears the canvas. Keep the previous frame until its replacement.
    if(viewport.dirty){
      renderer.setDrawingBufferSize(viewport.w,viewport.h,viewport.ratio)
      viewport.dirty=false
    }
    renderer.render(scene,camera)
  }
  function neutral(){
    keys.clear();pad.x=0;pad.y=0;pad.id=null;drag=null
    hud.pad.firstElementChild.style.transform='none'
    player.vx=0;player.vz=0
  }
  function schedule(rendered=false){
    clearTimeout(sleep);sleep=0;cancelAnimationFrame(request);request=0
    clock.reset(performance.now(),rendered?frameRate(false):undefined)
    if(!hidden&&!paused)request=requestAnimationFrame(frame)
    else neutral()
    sound.suspend(paused||hidden)
  }
  function pause(value){
    paused=value;schedule()
    if(!paused){sound.play(preferred||'close');preferred=null;wake()}
  }
  async function setting(k){
    if(k==='audio'){record.sound=!record.sound;sound.toggle(record.sound)}
    else if(k==='eco'){record.eco=!record.eco;resize()}
    else if(k==='hour'){
      record.hour=(record.hour+1)%3
      world.update(sim,camera,record.eco,record.hour)
      draw()
    }
    else if(k==='photo'){
      letter.hideForPhoto()
      draw()
      photo(canvas,hud.show)
      return
    }
    else if(k==='screen'){
      try{if(document.fullscreenElement)await document.exitFullscreen();else await document.documentElement.requestFullscreen()}
      catch{hud.show(t('当前窗口不支持全屏','Full screen is unavailable in this window.'))}
      return
    }
    save()
  }
  async function wear(key){
    if(busy||!Object.hasOwn(outfits,key)||record.score<unlocks[key])return
    busy=true
    post('fitting',{busy:true})
    try{
      const next=await createHero(key)
      if(lifetime.aborted){next.dispose();return}
      next.root.position.set(player.x,ground(player.x,player.z)+player.y,player.z)
      next.root.rotation.y=player.facing
      next.update(0,'idle',0)
      scene.add(next.root)
      hero.dispose()
      hero=next
      record.outfit=key
      save()
      post('wear',{outfit:key})
      if(!hidden)draw()
      preferred='discover'
      return true
    }catch{
      hud.show(t('换装未完成，请重试','Could not change outfit. Please try again.'))
    }finally{
      busy=false
      post('fitting',{busy:false})
    }
  }
  function start(){
    actions.trial={time:90,n:0};combo=0;lastCatch=-10
    preferred='discover'
  }
  function end(){
    const trial=actions.trial
    if(!trial)return
    actions.result={...trial,best:trial.n>record.best}
    record.best=Math.max(record.best,trial.n);actions.trial=null
    save();hud.refresh();hud.openPanel('results')
  }
  function resetView(){
    yaw=0;tilt=.069;zoom=6.13;freeLook=false;wake()
  }
  function warp(i){
    neutral();resetView()
    const [,x,z]=ports[i]
    Object.assign(player,{x,z,y:0,jump:0,facing:0});camBase=ground(x,z)
    swing=null;cheer=0;heading=.04
    // Face each landmark while retaining a clear opening shot.
    yaw=[0,-.47,-2.14,1.08][i]
    player.facing=heading=yaw
    camTilt=tilt=i===0?.069:.27;camDist=zoom
    nearest=wildlifeSystem.update(0,sim,player,yaw,record.eco)
    preferred='warp'
    combo=0;lastCatch=-10
  }
  function jump(){
    if(paused||hidden||player.jump>0)return
    wake();player.jump=.0001;cheer=0;sound.play('jump')
  }
  function tryCatch(){
    if(paused||hidden||swing)return
    wake();cheer=0
    const target=nearest&&nearest.active&&nearest.dist<=reach?nearest:null
    swing={p:0,target,done:false}
    if(target)heading=Math.atan2(target.p.x-player.x,target.p.z-player.z)-.18
    sound.play('swing')
  }
  function collect(b){
    const wasOpen=goldOpen(record),id=b.id
    b.active=false;b.root.visible=b.shade.visible=false;b.delay=id===5?34:14+id*1.9
    fx.burst(b.p,id)
    combo=sim-lastCatch<6?combo+1:1;lastCatch=sim
    const score=Math.round(species[id].score*Math.min(3,1+.5*(combo-1)))
    const isNew=record.counts[id]===0
    record.combo=Math.max(record.combo,combo)
    record.counts[id]++;record.score+=score
    if(actions.trial)actions.trial.n++
    save()
    hud.prize(id,score,isNew,combo)
    const complete=isNew&&kinds(record)===6
    sound.play(complete?'complete':isNew?'discover':'catch')
    if(combo>1&&!isNew)sound.play('combo')
    const newLook=Object.keys(unlocks).find(key=>record.score>=unlocks[key] && record.score-score<unlocks[key])
    if(complete)hud.show(t('图鉴集齐了！打开图鉴，带回 DSH。','Collection complete! Open the field guide to export it.'),3100)
    else if(!wasOpen&&goldOpen(record))hud.show(t('星光蝶出现了！去风车门前看看。','Look for the Starlight Butterfly at the windmill.'),3300)
    else if(newLook)hud.show(t('衣橱已解锁 · ','Unlocked · ')+outfits[newLook],2300)
    if(isNew)cheer=1.05
    nearest=null
  }

  function move(dt){
    const down=(a,b)=>Number(keys.has(a)||keys.has(b))
    let dx=down('KeyD','ArrowRight')-down('KeyA','ArrowLeft')+pad.x
    let dz=down('KeyS','ArrowDown')-down('KeyW','ArrowUp')+pad.y
    const n=Math.hypot(dx,dz),run=keys.has('ShiftLeft')||keys.has('ShiftRight')||Math.hypot(pad.x,pad.y)>.84
    const speed=(swing?.p < .65 ? .65 : run ? 7.7 : 4.3)/Math.max(1,n)
    const vx=(dx*Math.cos(yaw)+dz*Math.sin(yaw))*speed
    const vz=(dz*Math.cos(yaw)-dx*Math.sin(yaw))*speed
    if(n>.06){
      if(!swing)heading=Math.atan2(vx,vz)
      cheer=0;activeAt=sim
      if(!freeLook)tilt=damp(tilt,.323,3.7,dt)
    }
    player.vx=damp(player.vx,vx,15,dt);player.vz=damp(player.vz,vz,15,dt)
    let x=player.x+player.vx*dt,z=player.z+player.vz*dt
    for(const [a,b,r] of world.obstacles){
      const dx=x-a,dz=z-b,rr=r+.36
      if(dx*dx+dz*dz>=rr*rr)continue
      const d=rr/Math.max(.0001,Math.hypot(dx,dz));x=a+dx*d;z=b+dz*d
    }
    if(coast(x,z)<2.85){
      const d=2.85-coast(x,z)
      const gradX=coast(x+.1,z)-coast(x-.1,z),gradZ=coast(x,z+.1)-coast(x,z-.1)
      const len=Math.hypot(gradX,gradZ)||1
      x+=gradX/len*d;z+=gradZ/len*d
    }
    player.x=x;player.z=z
    if(player.jump){
      player.jump+=dt/.72
      if(player.jump>=1)player.jump=0
      player.y=4.85*player.jump*(1-player.jump)
    }
    if(swing){
      swing.p+=dt/.565
      if(!swing.done&&swing.p>=.38){
        swing.done=true
        const b=swing.target
        if(b&&b.active&&distance(b.p.x,b.p.z,x,z)<reach+.64)collect(b)
        else{
          sound.play('miss')
          if(!b)hud.show(t('再靠近一点，出现虫名时挥网','Move closer and swing when the insect name appears'),1200)
        }
      }
      if(swing.p>=1)swing=null
    }
    if(!swing&&cheer>0){
      heading=yaw;cheer=Math.max(0,cheer-dt)
    }
    player.facing=angle(player.facing,heading,swing?25:13,dt)
    hero.root.position.set(x,ground(x,z)+player.y,z)
    hero.root.rotation.y=player.facing
    const action=swing?'catch':player.jump?'jump':n>.06?(run?'run':'walk'):cheer>0?'cheer':'idle'
    const progress=swing?swing.p:player.jump||1-cheer/1.05
    hero.update(dt,action,progress)
    moveContact(shade,x,z)
    shade.scale.set(.68-.13*player.y,1,.47-.07*player.y)
  }

  function follow(dt){
    const {x,z}=player,sy=Math.sin(yaw),cy=Math.cos(yaw)
    let d=zoom
    // Shorten the arm on the player side of trunks and facades.
    for(const [ox,oz,r] of obstacleList){
      const a=ox-x,b=oz-z,along=a*sy+b*cy
      if(along<=0||along>d+r+.38)continue
      const side=Math.abs(a*cy-b*sy),rad=r+.35
      if(side>=rad)continue
      d=Math.min(d,Math.max(.53,along-Math.sqrt(rad**2-side**2)))
    }
    const extra=clamp(1-d/zoom)
    const targetTilt=Math.max(tilt,extra**1.6*1.38)
    camTilt=damp(camTilt,targetTilt,15,dt)
    camDist=d<camDist?d:damp(camDist,d,6,dt)
    camBase=damp(camBase,ground(x,z),16,dt)
    const baseArm=Math.min(camDist,zoom*Math.cos(camTilt))
    const arm=camera.aspect<.66&&baseArm>zoom*.95?baseArm+Math.min(1.3,(.66-camera.aspect)*6):baseArm
    const vertical=Math.max(zoom*Math.sin(camTilt),zoom*.59*clamp(1-arm/zoom))
    const aim=camBase+(1.84-.8*clamp(camTilt*1.6))+.27*player.y
    const camY=Math.max(aim+vertical,ground(x+sy*arm,z+cy*arm)+.44)
    camera.position.set(x+sy*arm,camY,z+cy*arm)
    camera.lookAt(x,aim,z)
    camera.updateMatrixWorld()
  }
  function marker(){
    if(!nearest||nearest.dist>reach||swing)return null
    project.copy(nearest.p)
    project.y+=.55
    project.project(camera)
    if(project.z>1||Math.abs(project.x)>1.03||Math.abs(project.y)>1.12)return null
    return {x:clamp((.5+project.x*.5)*innerWidth,46,innerWidth-46),
      y:clamp((.5-project.y*.5)*innerHeight,85,innerHeight-6),id:nearest.id}
  }
  function render(dt,elapsed=dt){
    sim+=dt
    if(actions.trial){
      actions.trial.time=Math.max(0,actions.trial.time-elapsed)
      if(actions.trial.time<=0){end();return}
    }
    move(dt);follow(dt)
    nearest=wildlifeSystem.update(dt,sim,player,yaw,record.eco)
    world.update(sim,camera,record.eco,record.hour)
    fx.update(dt,sim,player,bugs,viewport.pixels,hud.target)
    hud.update(sim,player,yaw,bugs,marker())
    if(hud.waiting||delivering){
      if(!delivering&&!reduced.matches)wake()
      delivering=hud.waiting
      letter(camera,dt,delivering,reduced.matches)
    }
    draw()
  }
  function frame(now){
    if(hidden||paused)return
    const idle=sim-activeAt>5&&!actions.trial
    const elapsed=clock.step(now,frameRate(idle))
    if(elapsed!==null)render(Math.min(elapsed,.1),elapsed)
    if(paused||hidden)return
    const wait=idle?clock.deadline-performance.now()-9:0
    if(wait>0){
      sleep=setTimeout(()=>{sleep=0;request=requestAnimationFrame(frame)},wait)
    }else request=requestAnimationFrame(frame)
  }

  function unlock(){sound.unlock()}
  window.addEventListener('pointerdown',unlock,{once:true,capture:true})
  window.addEventListener('keydown',unlock,{once:true,capture:true})
  window.addEventListener('keydown',e=>{
    if(e.ctrlKey||e.metaKey||e.altKey||e.isComposing||hidden||e.defaultPrevented)return
    const k=e.code
    if(k==='Escape'){
      e.preventDefault()
      if(!e.repeat)hud.openPanel(hud.panel?'':'settings')
      return
    }
    if(e.target.closest?.('textarea,input,select,[contenteditable]')||e.target.closest?.('button')&&(k==='Space'||k==='Enter'))return
    const menu={KeyG:'agent',KeyB:'book',KeyM:'map',KeyC:'wear',KeyP:'settings',KeyT:'missions'}[k]
    if(menu){if(!e.repeat)hud.openPanel(menu===hud.panel?'':menu);return}
    if(hud.panel)return
    if(k==='Space'||k.startsWith('Arrow'))e.preventDefault()
    if(e.repeat)return
    keys.add(k);wake()
    if(k==='Space')jump()
    if(k==='KeyH')void setting('photo')
    if(k==='KeyL')void setting('hour')
    if(k==='KeyE'||k==='KeyF')tryCatch()
    if(k==='KeyQ'){resetView();heading=yaw}
    if(k==='KeyR')hud.review()
  })
  window.addEventListener('keyup',e=>keys.delete(e.code))
  function activityChanged(){
    const blocked=inactive()||contextLost
    if(blocked===hidden)return
    hidden=blocked
    schedule()
    if(!hidden&&paused)draw()
  }
  onActivity(activityChanged)
  window.addEventListener('resize',resize)
  canvas.addEventListener('contextmenu',e=>e.preventDefault())
  canvas.addEventListener('pointerdown',e=>{
    if(drag||paused||hidden)return
    canvas.setPointerCapture(e.pointerId)
    drag={id:e.pointerId,x:e.clientX,y:e.clientY,far:0,button:e.button}
    wake()
  })
  canvas.addEventListener('pointermove',e=>{
    if(e.pointerId!==drag?.id)return
    const dx=e.clientX-drag.x,dy=e.clientY-drag.y
    drag.far+=Math.hypot(dx,dy);drag.x=e.clientX;drag.y=e.clientY
    if(drag.far<3)return
    yaw-=dx*.0063
    tilt=clamp(tilt+dy*.0046,.025,1.05);freeLook=true
    wake()
  })
  canvas.addEventListener('pointerup',e=>{
    if(e.pointerId!==drag?.id)return
    if(drag.far<6&&drag.button===0)tryCatch()
    drag=null
  })
  canvas.addEventListener('lostpointercapture',e=>{if(drag?.id===e.pointerId)drag=null})
  canvas.addEventListener('wheel',e=>{
    e.preventDefault();wake()
    zoom=clamp(zoom+Math.sign(e.deltaY)*.56,4.35,10.6)
  },{passive:false})
  function padMove(e){
    if(pad.id!==e.pointerId)return
    const box=hud.pad.getBoundingClientRect(),r=box.width*.33
    const x=e.clientX-box.left-box.width/2,y=e.clientY-box.top-box.height/2
    const s=Math.max(r,Math.hypot(x,y))
    pad.x=x/s;pad.y=y/s
    hud.pad.firstElementChild.style.transform='translate('+pad.x*r+'px,'+pad.y*r+'px)';wake()
  }
  hud.pad.addEventListener('pointerdown',e=>{
    if(pad.id!==null||paused||hidden)return
    hud.pad.setPointerCapture(e.pointerId);pad.id=e.pointerId;padMove(e)
  })
  hud.pad.addEventListener('pointermove',padMove)
  hud.pad.addEventListener('lostpointercapture',e=>{
    if(pad.id!==e.pointerId)return
    pad.id=null;pad.x=pad.y=0;hud.pad.firstElementChild.style.transform='none'
  })
  canvas.addEventListener('webglcontextlost',e=>{
    if(lifetime.aborted)return
    e.preventDefault();contextLost=true;activityChanged()
    fail(t('图形设备暂时不可用，正在等待恢复。','Waiting for the graphics device to recover.'))
  })
  canvas.addEventListener('webglcontextrestored',()=>{contextLost=false;byId('loading').hidden=true;activityChanged()})
  resize()
  if(!hidden)render(0)
  byId('loading').hidden=true
  post('ready')
  schedule(!hidden)
}
main().catch(()=>{
  if(lifetime.aborted)return
  fail(t('无法加载鲸屿，请检查本地模型和硬件加速设置。','Whale Island could not load. Check local models and hardware acceleration.'))
  post('error')
  closeScene()
})
