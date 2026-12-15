import { createArmillary, glow, star } from './armillary.mjs'
import { nextSignal } from './signal.mjs'
import { createSkyway } from './skyway.mjs'
import { loadAtlas } from './graphics.mjs'

const clamp = n => Math.min(1, Math.max(0, n))
const horizon = .57
const { sin, cos } = Math

// The dolly and wind move each frame, but the seed offsets never change.
const motes = Array.from({ length:64 }, (_, i) => ({
  x:.77*cos(i*21.7), y:.54*sin(i*13.21)-.08,
}))
const streaks = Float64Array.from({ length:100 }, (_, i) => sin(i*47.1))

// Long penumbrae sweep through the haze as the two bezels open. Fall off
// both across each ray and towards its tip, leaving the title area clear.
function dawn(ctx, rays, cx, water, h, {time, progress, pulse, yaw}) {
  ctx.save()
  ctx.translate(cx,water)
  ctx.fillStyle = rays
  for (let i=0; i<12; i++) {
    const side = i%2 ? -1 : 1
    const length = h*(.38+.17*cos(i*71)+pulse*.15)
    ctx.save()
    const sweep = .51+.38*cos(i*4.5)+.09*sin(time*.4+i)+.12*(1-progress)
    ctx.rotate(-side*sweep-yaw*.06)
    ctx.scale(side*length,length)
    ctx.globalAlpha = .086+.041*sin(time*.7+i)+.085*pulse
    const spread = .028+.024*cos(i*23)
    ctx.beginPath()
    ctx.moveTo(0,0)
    ctx.lineTo(1,-spread)
    ctx.lineTo(1,spread)
    ctx.fill()
    ctx.restore()
  }
  ctx.restore()
}

// Particles are distributed along a camera dolly. They fade at both ends of
// its depth range, so long launches never need a visible reset or a timer.
function pollen(ctx, width, height, cx, cy, frame) {
  const { time, progress, yaw, pitch, pulse } = frame
  const travel = time*.058 + progress*.58
  for (let i=0; i<motes.length; i++) {
    const z = (travel + i*.618034) % 1
    const k = .36/(1.19-z)
    const x = cx + width*k*(motes[i].x+.055*sin(time*.37+i)-.064*yaw)
    const y = cy + height*k*(motes[i].y+.052*cos(time*.5+i)-.045*pitch)
    if (x<0 || x>width || y<0 || y>height*.82) continue
    const s = (.55+.9*k)*Math.min(height/780,1.5)
    const intensity = sin(z*Math.PI) * (.68+.31*sin(i*73+time*2.1))
    ctx.globalAlpha = Math.min(1,intensity*(1+.9*pulse))
    if (i%5 === 0) {
      glow(ctx,x,y,s*11,s*11,'#ffda91',.64)
      star(ctx,x,y,s*3,s*4.2,'#fff9ce')
    } else {
      ctx.fillStyle = i%2 ? '#fff9db' : '#fff'
      ctx.beginPath()
      ctx.arc(x,y,s,0,Math.PI*2)
      ctx.fill()
    }
  }
  ctx.globalAlpha = 1
}

// The runner sends the light from a collected star to the observatory.
// Its curved path ends at the live projected centre, even during a pan.
function sendStar(ctx, from, x, y, age, height) {
  for (let i=22; i>=0; i--) {
    const u = age/.57-i*.012
    if (u<0 || u>1) continue
    const px = from.x+(x-from.x)*u
    const py = from.y+(y-from.y)*u - height*.112*4*u*(1-u)
    const s = (1-i/23)*Math.min(height*.0029,4)
    ctx.globalAlpha = 1-i/23
    ctx.fillStyle = '#fff5b7'
    ctx.beginPath()
    ctx.arc(px,py,s,0,Math.PI*2)
    ctx.fill()
    if (!i) {
      glow(ctx,px,py,s*15,s*15,'#ffbf54')
      star(ctx,px,py,s*3,s*5,'#ffffed')
    }
  }
  ctx.globalAlpha = 1
}

function lightOnWater(ctx, cx, y, width, height, t, pulse, age) {
  glow(ctx,cx,y,width*.42,height*.027,'#ffebaf',.44+pulse*.48)
  // Horizontal wind streaks are also visible on machines with no WebGL.
  for (let i=0; i<streaks.length; i++) {
    const depth = (.097*i+t*.092)%1
    const w = depth*height*.13
    const x = cx+streaks[i]*(.008*width+w)+sin(t*1.45+i)*w*.11
    ctx.globalAlpha = sin(depth*Math.PI)**2 * (.54+.45*cos(t*4+i)) * .83
    ctx.fillStyle = i%3 ? '#ffdf9a' : '#fffedd'
    ctx.fillRect(x,y+depth*height*.19,1+w*.23,.55+depth)
  }
  ctx.globalAlpha = 1
  if (age<0 || age>1.34) return
  const u = age/1.34
  for (let i=0; i<3; i++) {
    const d = u-i*.074
    if (d<=0) break
    ctx.globalAlpha = (1-u)**2
    ctx.strokeStyle = '#fff2b6'
    ctx.lineWidth = i ? 1.15 : 2.2
    ctx.beginPath()
    ctx.ellipse(cx, y+height*(.009+d*.115), width*(.04+d*.68), height*(.008+d*.109), 0, 0, Math.PI*2)
    ctx.stroke()
  }
  ctx.globalAlpha = 1
}

export function mountSky(meter, interactive, wake, signal) {
  const stage = meter.closest('.launch-screen')
  const image = stage.querySelector('.skyline')
  const west = stage.querySelector('.west')
  const east = stage.querySelector('.east')
  const sea = stage.querySelector('#tide')
  const sky = stage.querySelector('#firmament')
  const ctx = sky.getContext('2d')
  if (!ctx) return { update() {}, notify() {}, start() {}, prepare() {}, release() {} }
  // Keep decorative CSS keyframes on the sky clock. Otherwise tiny stars
  // can keep the entire translucent window compositing at the display rate.
  const accents = [...stage.querySelectorAll('.meteor, .starlight, .meter-tick')]
  let animations
  function syncAccents(time) {
    if (!animations) {
      animations = accents.flatMap(node => node.getAnimations({ subtree:true }))
        .filter(animation => animation.animationName === 'meteor' || animation.animationName === 'twinkle')
      for (const animation of animations) animation.pause()
    }
    for (const animation of animations) {
      if (animation.playState !== 'idle') animation.currentTime = time * 1000
    }
  }
  const armillary = createArmillary()
  const whale = stage.querySelector('.sky-whale')
  const skyway = createSkyway(ctx,whale)
  let scene = 'shell', openedAt = -Infinity, joyAt = -Infinity
  function notify(event) {
    const next = nextSignal(scene,event)
    if (scene===next) return false
    scene = next
    openedAt = time
    stillFrame = false
    return true
  }
  const rays = ctx.createLinearGradient(0,0,1,0)
  rays.addColorStop(0,'#fff9cf08')
  rays.addColorStop(.41,'#fff4cd')
  rays.addColorStop(1,'#fff3c100')
  let w, h, top, base, meterWidth, left, last = -Infinity, previous = 0, time = 0
  let yaw = 0, pitch = 0, aimX = 0, aimY = 0
  let ripple, flight, arrived, drawSea, approach = 0
  let stillFrame = false
  function resize() {
    const screen = stage.getBoundingClientRect()
    const bar = meter.getBoundingClientRect()
    w = screen.width
    h = screen.height
    top = screen.top
    left = bar.left-screen.left
    meterWidth = bar.width
    base = bar.top-screen.top
    // Keep the text and mascot independent of the softer atmosphere and
    // refraction layers. Retina and ultrawide windows have the same budget.
    const density = Math.min(devicePixelRatio, 1152/w, 720/h)
    if (sky.width !== Math.round(w*density)) sky.width = Math.round(w*density)
    if (sky.height !== Math.round(h*density)) sky.height = Math.round(h*density)
    ctx.setTransform(density,0,0,density,0,0)
    ctx.imageSmoothingQuality = 'medium'
    const waterScale = Math.min(devicePixelRatio,768/w,480/h)
    const sw = Math.round(w*waterScale), sh = Math.round(h*waterScale*(1-horizon))
    if (sea.width !== sw) sea.width = sw
    if (sea.height !== sh) sea.height = sh
    last = -Infinity
    stillFrame = false
  }
  resize()
  const observer = new ResizeObserver(([entry]) => {
    if (w===entry.contentRect.width && h===entry.contentRect.height) return
    resize()
    wake()
  })
  observer.observe(stage)
  signal.addEventListener('abort',()=>observer.disconnect(),{once:true})
  stage.addEventListener('pointermove',event=>{
    if (!interactive()) return
    aimX = 2*clamp(event.clientX/w)-1
    aimY = 2*clamp((event.clientY-top)/h)-1
  }, {passive:true,signal})
  stage.addEventListener('pointerleave',()=>{ aimX = aimY = 0 },{signal})
  stage.addEventListener('pointerdown',event=>{
    if (!interactive() || event.button !== 0) return
    const rect = stage.getBoundingClientRect()
    const y = ((event.clientY-rect.top)/h-horizon)/(1-horizon)
    if (y>=0) ripple = { x:(event.clientX-rect.left)/w, y, at:time }
  }, {passive:true,signal})

  function start(graphics, motion) {
    loadAtlas(new URL('./sky-whale.webp',import.meta.url).href, motion, {image:whale})
    image.decode().then(()=>{
      motion.throwIfAborted()
      return graphics.ocean(sea,image)
    }).then(draw=>{
      if (motion.aborted) return
      drawSea = draw
      wake()
    }).catch(()=>{ /* The original sea and animated highlights remain visible. */ })
  }

  function release(covered) {
    animations = undefined
    sea.hidden = true
    drawSea = arrived = ripple = flight = undefined
    approach = 0
    stillFrame = false
    skyway.release(covered)
  }

  function update(now, position, still, caught, due, finishAt = now) {
    if (!w || !h) return
    const p = position/100
    const passed = previous<.34 && p>=.34 || previous<.72 && p>=.72
    if (p<1 || still) arrived = undefined
    if (p<previous || still) {
      flight = ripple = undefined
      aimX = aimY = yaw = pitch = 0
    }
    previous = p
    if (still && stillFrame) return
    // Slow drifting layers need fewer updates than a hand or a moving head.
    // Immediately paint catches, milestones, the finish and a fresh touch.
    if (!due && !still && !stillFrame && sky.dataset.signal===scene && !passed && !caught &&
        (p!==1 || !stage.dataset.crossing || stage.dataset.crossing==='cover') && ripple?.at!==time) return
    stillFrame = still
    const dt = Math.min(.12, Math.max(0,now-last)*.001)
    last = now
    if (!still) time += dt
    const t = still ? 0 : time
    if (caught) joyAt = t
    const joy = still ? 0 : sin(Math.PI*clamp((t-joyAt)/1.16))
    const signalAge = still ? Infinity : Math.max(0,t-openedAt)
    if (!still && p===1 && arrived==null) arrived = Math.min(now,finishAt)
    if (!still && (passed || caught)) flight = { x:left+p*meterWidth, y:base-h*.087, at:t }
    const age = flight ? t-flight.at : Infinity
    const arrival = arrived==null ? -1 : (now-arrived)*.001
    // The foreground covers the water and the observatory near the end.
    // Preserve their last composite instead of feeding invisible GPU work.
    if (arrival>=0 && stage.dataset.crossing && (!due || skyway.progress>=.7 || stage.dataset.crossing==='cover')) {
      skyway.hold(w,h,arrival)
      return
    }
    const lightAge = arrival>=0 ? arrival : age-.55
    const pulse = lightAge<0 ? 0 : sin(Math.PI*clamp(lightAge/1.05)**.55)
    const follow = 1-Math.exp(-dt*5.5)
    yaw += ((p===1 ? 0 : aimX)-yaw)*follow
    pitch += ((p===1 ? 0 : aimY)-pitch)*follow
    const progress = still ? .58 : p
    const shift = -.012*yaw
    const zoom = 1.027+.052*progress
    // Respond to real phase signals, never an estimated percentage alone.
    const closing = scene==='workbench' || scene==='session' || scene==='ready'
    const distance = closing ? 1 : scene==='plugins' ? .4 : 0
    approach = still ? 0 : Math.min(distance, approach+dt/.55)
    const frame = { time:t, progress, yaw, pitch, shift, zoom, pulse, arrival, approach }
    image.style.transform = 'translate3d('+(shift*w)+'px,0,0) scale('+zoom+')'
    const pan = shift*3.1
    const spread = progress*.135
    west.style.transform = 'translate3d('+100*(pan-spread+.081*cos(t*.57))+'%,'+(-52+5*sin(t*.54)-pitch*6)+'%,0)'
    east.style.transform = 'translate3d('+100*(pan+spread-.071*sin(t*.52))+'%,'+(-45+6*sin(t*.4)-pitch*7)+'%,0) scaleX(-1)'
    if (sea.hidden !== (still || !drawSea)) sea.hidden = still || !drawSea
    if (!sea.hidden) {
      if (ripple && t-ripple.at<1.65) frame.ripple = {...ripple,age:t-ripple.at}
      drawSea(frame)
    }
    if (!still) syncAccents(t)
    const water = h*horizon
    const cx = w*(.5+shift*1.55)
    const radius = Math.min(h,w*.83) * (.071+.026*progress)
    const cy = water-radius*1.04
    ctx.clearRect(0,0,w,h)
    dawn(ctx,rays,cx,water,h,frame)
    skyway.swim(w,h,cx,cy,frame,scene,signalAge,joy)
    armillary(ctx,cx,water,radius,frame)
    lightOnWater(ctx,cx,water,w,h,t,pulse,lightAge)
    pollen(ctx,w,h,cx,cy,frame)
    if (!still && age<.85) sendStar(ctx,flight,cx,cy,age,h)
    if (arrival>0 && !still) {
      const u = clamp(arrival/.67)
      glow(ctx,cx,cy,w*.62*u+1,h*.48*u+1,'#fff3c7',.52*u)
      glow(ctx,cx,cy,w*.6,h*.029,'#fffcca',.62*u)
    }
    skyway.seal(cx,cy,radius,scene)
    if (sky.dataset.signal!==scene) sky.dataset.signal=scene
  }
  return { update, notify, start, prepare: skyway.prepare, release,
    get obscured() { return skyway.progress >= .42 } }
}
