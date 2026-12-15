import { OFFICIAL_WHALE_PATH } from '../whale-particles.mjs'
import { glow, star } from './armillary.mjs'
import { createCrossing } from './crossing.mjs'
import { route } from './signal.mjs'

const { PI, sin, cos } = Math
const clamp = x => Math.max(0,Math.min(1,x))
const ease = x => clamp(x)**2*(3-2*clamp(x))
// Two seconds of motion at 30 Hz. Baking at the projected size keeps the
// full cycle inside a single 1584 by 1440 texture.
const cycle = 60, cols = 6, cellW = 264, cellH = 144
const whaleMark = new Path2D(OFFICIAL_WHALE_PATH)

// Folder, extension, terminal and conversation. The paths are on a common
// 24-unit grid and are only traced once, even on a slow cold launch.
const signs = [
  new Path2D('M2 19V5Q2 4 4 4H9L12 7H20Q22 7 22 9V18Q22 20 20 20H4Q2 20 2 19M3 10H21'),
  new Path2D('M3 5H9C7 -1 17 -1 15 5H20V10C26 8 26 18 20 16V21H14C16 15 6 15 8 21H3V16C9 18 9 8 3 10Z'),
  new Path2D('M4 5L11 12L4 19M13 19H22'),
  new Path2D('M5 18Q2 16 2 11C2 1 22 1 22 11C22 16 17 20 10 19L5 22Z M8 11H8.1M12 11H12.1M16 11H16.1'),
]

// The glow is a narrow, travelling ribbon rather than a full-screen filter.
function currents(ctx,w,h,t,pitch,energy,gradient) {
  ctx.save()
  ctx.scale(w,h)
  ctx.fillStyle=gradient
  ctx.strokeStyle=gradient
  for (let i=0;i<3;i++) {
    const v=t*.42+i*.56
    const a=.21+.075*sin(v)+.038*i
    const b=-.062+.135*cos(v*.88)+pitch*.038
    const c=.33+.12*sin(v*1.1)-.04*i
    const d=.11+.1*cos(v+.7)+.048*i
    ctx.beginPath()
    ctx.moveTo(-.02,a)
    ctx.bezierCurveTo(.32,b,.59,c,1.02,d)
    ctx.bezierCurveTo(.64,c-.062,.4,b+.043,-.02,a-.12)
    ctx.globalAlpha=.14+energy*.06
    ctx.fill()
    ctx.beginPath()
    ctx.moveTo(-.02,a)
    ctx.bezierCurveTo(.32,b,.59,c,1.02,d)
    ctx.lineWidth=.001
    ctx.globalAlpha=.48
    ctx.stroke()
  }
  ctx.restore()
}

function swimmer(ctx,sheet,x,y,width,beat,bank,direction,opacity,trail) {
  if (!sheet.complete || !sheet.naturalWidth || opacity<.01) return
  const frame=Math.floor(cycle*(beat%1))
  const height=width*cellH/cellW
  ctx.save()
  ctx.translate(x,y)
  ctx.rotate(bank)
  ctx.scale(direction,1)
  ctx.globalAlpha=opacity
  if (trail) {
    // Fade the stream from the flukes into pinpricks of light.
    const phase=beat*2*PI
    // Anchor at column 207 of the current frame, including the pitch of the tail.
    const low=width*(.11*cos(frame*2*PI/cycle+.39)-.028)
    glow(ctx,0,0,width*.77,height*.78,'#7beaff',.41)
    ctx.save()
    ctx.scale(width,width)
    for(let i=0;i<3;i++){
      const sway=height/width*(.15*cos(phase*.5+i)+.07*i)
      ctx.strokeStyle=trail[i%2]
      ctx.lineWidth=Math.max(.6/width,i===1?.004:.007)
      ctx.globalAlpha=opacity*(.54-.09*i)
      ctx.beginPath()
      ctx.moveTo(.284,low/width)
      ctx.bezierCurveTo(.62,low/width+.033*i,.8,sway,1.32-.12*i,sway-.076)
      ctx.stroke()
    }
    ctx.restore()
    for(let i=0;i<22;i++){
      const k=(i*.618+beat*.9)%1
      const tx=width*(.27+k)
      const ty=low*(1-k)+height*(.22*sin(4*k-phase+i*54)-.08)*k
      ctx.globalAlpha=opacity*(1-k)
      const s=width*(.005+i%4*.002)
      star(ctx,tx,ty,s,s*1.6,i%3?'#f3ffff':'#ffedab')
    }
    ctx.globalAlpha=opacity
  }
  ctx.drawImage(sheet,(frame%cols)*cellW,Math.floor(frame/cols)*cellH,cellW,cellH,-width/2,-height/2,width,height)
  ctx.restore()
}

function pod(ctx,sheet,w,h,{time:t, progress, yaw, pitch, arrival, pulse, approach},excitement,trail,crossing) {
  const maxWidth=Math.min(w,h*1.83)
  const drift=t*.064+progress*.138
  // A second pass enters from the opposite bank when the host is slow.
  const pass=drift+.14
  const lane=pass%1
  const dir=Math.floor(pass)%2 ? -1 : 1
  // The workbench can replace this document immediately on readiness. Let
  // the lead swimmer turn in while the last services are still starting.
  const near=ease(approach)
  const x=.5+dir*(.5-lane)*(.94-.48*near)-yaw*.022
  const distance=Math.abs(x-.5)
  const edge=ease((distance-.13)/.24)
  const cloudCover=(1-near)*ease((Math.abs(lane-.5)-.39)/.11)
  const altitude=.062*ease((distance-.12)/.13)+.102*ease((distance-.25)/.14)
  const y=.343-altitude+.011*sin(t*1.74)-pitch*.011-.022*excitement
  const bank=dir*(.073*sin(t*1.3)-.21*sin(2*PI*lane)+.19*excitement)
  const fade=arrival<0 ? 1 : 1-.38*ease(arrival/.78)
  const size=maxWidth*(.127+.054*edge+.023*excitement+.155*near)
  const beat=.31+t*.5
  const turn=sin(t*.46)*.06
  // Small, distant companions move more slowly than the guide.
  for(let i=0;i<2;i++){
    const u=(.12+t*.029+progress*.17-i*.066)%1.28
    const v=.311+.029*sin(5.2*u+turn)+i*.029
    swimmer(ctx,sheet,w*(u-.035-yaw*.012),h*v,maxWidth*(.055-.017*i),
      beat*.78+i*.4,-.16+turn,-1,fade*(.45-.12*i),false)
  }
  const passing = arrival>=0 && crossing.draw(w,h,arrival,{x,y,size:size/w,bank,dir})
  if (!passing) crossing.reset()
  // The atlas can finish decoding after readiness. Cross-fade only once
  // the corresponding near pose really exists.
  const distant = passing ? 1-ease(crossing.progress/.14) : 1
  if (distant) swimmer(ctx,sheet,x*w,y*h,size,beat,bank,dir,distant*fade*(1-cloudCover)*.97,trail)
  if (pulse>.01) glow(ctx,x*w,y*h,size*.43,size*.19,'#aeffff',.42*pulse*(1-cloudCover))
}

// Paint the two traces as curves in world coordinates. A marker and the
// light running to it use the same quadratic to stay attached during parallax.
function arc(ctx,x0,y0,x1,y1,bow,portion,bright,scale) {
  const dx=x1-x0, dy=y1-y0
  const x=q=>x0+q*dx, y=q=>y0+q*dy-4*q*(1-q)*bow
  ctx.beginPath()
  ctx.moveTo(x0,y0)
  ctx.quadraticCurveTo(x(.5),y0+dy*.5-bow*2,x1,y1)
  ctx.lineWidth=scale*.91
  ctx.strokeStyle=bright?'#fff4bfab':'#d8f8ff61'
  ctx.stroke()
  for(const a of [.23,.58,.86]){
    ctx.fillStyle=bright?'#fff9ca':'#d9faff'
    ctx.beginPath()
    ctx.arc(x(a),y(a),scale*(a===.58?1.9:1.15),0,2*PI)
    ctx.fill()
  }
  const at=clamp(portion)
  const sx=x(at),sy=y(at)
  const k=scale*1.12
  glow(ctx,sx,sy,k*21,k*18,bright?'#ffd875':'#7beaff',.76)
  star(ctx,sx,sy,k*4,k*6,'#ffffff')
}

function emblem(ctx, icon, x, y, scale, hot) {
  ctx.save()
  ctx.translate(x,y)
  ctx.scale(scale,scale)
  glow(ctx,0,0,34,34,'#73dcff',.58)
  glow(ctx,0,0,23,23,'#1152ad',.95)
  ctx.translate(-12,-12)
  ctx.lineCap=ctx.lineJoin='round'
  ctx.lineWidth=3.6
  ctx.strokeStyle='#23499c70'
  ctx.stroke(icon)
  ctx.lineWidth=1.85
  ctx.strokeStyle=hot?'#fff5b9':'#ffffff'
  ctx.stroke(icon)
  ctx.restore()
}

function constellation(ctx,w,h,cx,cy,frame,level,age) {
  const { time:t, zoom, shift, pitch, pulse }=frame
  const s=Math.max(.64,Math.min(w/1400,h/850,1.6))
  for(const side of [-1,1]){
    const left=side<0
    const originX=w*(.5+shift+(left?-.438:.452)*zoom)
    const originY=h*(.57-(left?.392:.301)*zoom)
    const firstX=cx+w*side*.287
    const firstY=h*(.352+.012*sin(t*.7+side)-pitch*.02)
    const secondX=cx+w*side*.172
    const secondY=h*(.408+.009*sin(t*.86+side)-pitch*.026)
    const anchor=level>=(left?2:3)
    const linked=level>=(left?4:5)
    const beam=.65+.26*sin(t*2.7+side)
    if(level>=1) {
      glow(ctx,originX,originY,41*s,41*s,anchor?'#ffd875':'#b8f8ff',beam)
      star(ctx,originX,originY,7*s,14*s,'#fffce0')
      arc(ctx,originX,originY,firstX,firstY,h*.044,(t*.49+(left?.4:0))%1,anchor,s)
      if(!anchor)star(ctx,firstX,firstY,4*s,7*s,'#e1faff')
    }
    if(anchor) {
      arc(ctx,firstX,firstY,secondX,secondY,h*.018,(t*.49+.65)%1,linked,s)
      emblem(ctx,signs[left?0:1],firstX,firstY,s*(1+.14*beam),level===(left?2:3))
    }
    if(linked) {
      arc(ctx,secondX,secondY,cx,cy,.031*h,(t*.72+side*.25+1)%1,true,s)
      emblem(ctx,signs[left?2:3],secondX,secondY,s*(.92+.09*beam),level===(left?4:5))
    }
    if (age<1.26 && level>0) {
      const u=ease(age/1.26)
      const key=originX+(cx-originX)*u
      const y=originY+(cy-originY)*u-h*.085*sin(PI*u)
      glow(ctx,key,y,54*s,15*s,'#fff4cc',.8*sin(PI*u))
      star(ctx,key,y,7*s,11*s,'#fffdd4')
    }
    if (anchor) {
      const water=h*.57
      const strength=.28+.14*beam+.18*pulse
      glow(ctx,originX,water,44*s,5*s,'#ffe392',strength)
      glow(ctx,originX,water+23*s,9*s,56*s,'#ffe392',strength)
    }
  }
}

export function createSkyway(ctx, image) {
  const crossing=createCrossing(ctx.canvas.closest('.launch-screen'))
  const gradient=ctx.createLinearGradient(0,0,1,0)
  for(const [at,color] of [[0,'#8cfff300'],[.15,'#61faff'],[.4,'#77dfff0c'],[.63,'#a4beff10'],[.87,'#79edff'],[1,'#faf9ff00']])
    gradient.addColorStop(at,color)
  const trail=['#baf7ff','#ffedb4'].map(color=>{
    const tint=ctx.createLinearGradient(.284,0,1.25,0)
    tint.addColorStop(0,color)
    tint.addColorStop(1,color+'00')
    return tint
  })
  const markFill=ctx.createLinearGradient(0,3,0,47)
  markFill.addColorStop(0,'#51ddff')
  markFill.addColorStop(1,'#1644a1')
  return {
    prepare: crossing.prepare,
    release: crossing.release,
    get progress() { return crossing.progress },
    hold(w,h,age) {
      crossing.draw(w,h,age)
    },
    swim(w,h,cx,cy,frame,name,age,joy) {
      const level=route.indexOf(name)
      currents(ctx,w,h,frame.time,frame.pitch,level/6,gradient)
      pod(ctx,image,w,h,frame,joy,trail,crossing)
      constellation(ctx,w,h,cx,cy,frame,level,age)
    },
    seal(x,y,radius,name) {
      if (route.indexOf(name)<4) return
      ctx.save()
      const size=radius*(name==='ready'?1.01:.77)
      ctx.translate(x,y)
      ctx.scale(size/50,size/50)
      ctx.translate(-25,-25)
      ctx.lineWidth=2.7
      ctx.strokeStyle='#fffbe5'
      ctx.stroke(whaleMark)
      ctx.fillStyle=markFill
      ctx.fill(whaleMark)
      ctx.restore()
    }
  }
}
