// A small perspective model for the observatory's brass armillary. Project the
// band edges, inlay and jewels from the same rotating planes so they turn
// together. One transparent tile supplies both the sculpture and its reflection.
const tau = Math.PI * 2
const { cos, sin } = Math
const smooth = n => {
  const u = Math.min(1, Math.max(0, n))
  return u * u * (3 - 2 * u)
}

// Each edge follows the same directions on its plane. Keep the original
// segment count and project both edges anew as the camera moves.
function arc(start, sweep, points = new Float64Array(2*(Math.ceil(16*sweep)+1))) {
  const count = points.length/2-1
  for (let i=0; i<=count; i++) {
    const at = start+sweep*i/count
    points[2*i] = cos(at)
    points[2*i+1] = sin(at)
  }
  return points
}
const rear = arc(Math.PI,Math.PI)
const front = arc(0,Math.PI)
const ring = arc(0,tau)
const sweep = Math.PI-.16
const leftEdge = arc(1.65,sweep)
const rightEdge = arc(-1.49,sweep)

function polar(project, angle, radius) {
  return project(cos(angle)*radius,sin(angle)*radius)
}

function plane(yaw, tilt, roll) {
  const c = cos(yaw), s = sin(yaw), ct = cos(tilt), st = sin(tilt)
  const ca = cos(roll), sa = sin(roll)
  return (u, v, depth = 0, path, move = false) => {
    const x = u*c + depth*s, z = depth*c - u*s
    const y = v*ct - z*st
    const scale = 600 / (600 - z*ct - v*st)
    const px = (x*ca - y*sa)*scale, py = (x*sa + y*ca)*scale
    // Write the band directly to its path. Only the handful of separate
    // jewels need a pair of coordinates back.
    if (move) path.moveTo(px,py)
    else if (path) path.lineTo(px,py)
    else return [px,py]
  }
}

function band(ctx, project, points, radius, width, fill, depth = 0) {
  ctx.beginPath()
  for (let i=0; i<points.length; i+=2) project(points[i]*radius, points[i+1]*radius, depth, ctx)
  const inner = radius-width
  for (let i=points.length-2; i>=0; i-=2) project(points[i]*inner, points[i+1]*inner, depth, ctx)
  ctx.closePath()
  ctx.fillStyle = fill
  ctx.fill()
}

// Colours are a fixed palette. A unit gradient is independent of its
// projected size and can be shared across both canvases.
const glows = new Map()
export function glow(ctx, x, y, rx, ry, color, strength = 1) {
  ctx.save()
  ctx.translate(x, y)
  ctx.scale(rx, ry)
  ctx.globalAlpha *= strength
  let light = glows.get(color)
  if (!light) {
    light = ctx.createRadialGradient(0,0,0,0,0,1)
    light.addColorStop(0, color)
    light.addColorStop(.28, color+'91')
    light.addColorStop(1, color+'00')
    glows.set(color,light)
  }
  ctx.fillStyle = light
  ctx.fillRect(-1,-1,2,2)
  ctx.restore()
}

const rays = new Float64Array(16)
for (let i=0; i<8; i++) {
  const d = i%2 ? .25 : 1
  rays[2*i] = cos(i*tau/8)*d
  rays[2*i+1] = sin(i*tau/8)*d
}

export function star(ctx,x,y,rx,ry,color) {
  ctx.beginPath()
  for (let i=0; i<rays.length; i+=2) {
    ctx.lineTo(x+rx*rays[i], y+ry*rays[i+1])
  }
  ctx.fillStyle = color
  ctx.fill()
}

function jewel(ctx, x, y, size, angle, gold) {
  ctx.save()
  ctx.translate(x,y)
  ctx.rotate(angle)
  ctx.scale(size,size)
  for (let i=0; i<2; i++) {
    ctx.beginPath()
    ctx.moveTo(0,-1)
    ctx.lineTo(.48,0)
    ctx.lineTo(0,1)
    ctx.lineTo(-.48,0)
    ctx.closePath()
    ctx.fillStyle = i ? '#6b92bf' : gold
    ctx.fill()
    ctx.scale(.55,.68)
  }
  star(ctx,0,0,.62,1.45,'#fffde7')
  ctx.restore()
}

export function createArmillary() {
  const dialEdge = arc(0,Math.PI/2-.16)
  const tile = document.createElement('canvas')
  // Largest on-screen ring radius is 0.097 x 900 physical pixels. Keep
  // headroom for thin lines without supersampling the reflection twice.
  const density = 1.25
  tile.width = 460*density
  tile.height = 288*density
  const ctx = tile.getContext('2d')
  ctx.setTransform(density,0,0,density,230*density,180*density)
  const brass = ctx.createLinearGradient(-91,-78,105,78)
  for (const [at,color] of [[0,'#fffdd1'],[.12,'#d19c51'],[.24,'#fff7bb'],[.42,'#ffdfa2'],
    [.56,'#bf7644'],[.77,'#fff5bb'],[.92,'#fffce9'],[1,'#ffb15d']]) brass.addColorStop(at,color)

  return (out,x,water,radius,{time:t, progress:p, pulse, yaw, pitch, arrival}) => {
    const a = smooth((p-.18)/.22)
    const b = smooth((p-.52)/.24)
    const ready = smooth(arrival/.8)
    const energy = .18 + .24*a + .28*b + .3*ready
    const revolve = .28*sin(t*.65) + yaw*.34
    const frame = plane(revolve*.52, pitch*.18, 0)
    const left = plane(-1.13*(1-a)+revolve*.68, .24*cos(t*.58)+pitch*.27, -.4*(1-a))
    const right = plane(1.2*(1-b)-revolve*.82, -.29*sin(t*.62)+pitch*.25, .44*(1-b))
    const ecliptic = plane(.25*cos(t*.63), 1.34+.15*sin(t*.7), -.36+.13*sin(t*.42))
    ctx.clearRect(-230,-180,460,288)
    // The two halves open towards the camera as the runner collects the
    // corresponding stars. An inclined orbit passes behind and in front.
    glow(ctx,0,4,129,134,'#ffeab7',.25+energy*.38)
    band(ctx,ecliptic,rear,158,1.25,'#fff7c9')
    band(ctx,frame,ring,110,1.04,'#ffedb2')
    const orbit = t*.18+p*1.2
    for (const large of [false,true]) {
      ctx.beginPath()
      for (let i=0;i<48;i++) {
        if ((i%6 === 0) !== large) continue
        const at = tau*i/48+orbit
        const u = cos(at), v = sin(at), r = large ? 117 : 113
        frame(u*108,v*108,0,ctx,true)
        frame(u*r,v*r,0,ctx)
      }
      ctx.lineWidth = large ? 1.75 : .92
      ctx.strokeStyle = large ? '#fffdce' : '#fff7c3bf'
      ctx.stroke()
    }
    for (const [project,start,edge,opened] of [[left,1.65,leftEdge,a],[right,-1.49,rightEdge,b]]) {
      band(ctx,project,edge,101,11,'#b38148',-4)
      band(ctx,project,edge,102,11,brass)
      band(ctx,project,edge,100,6.5,'#f7f4e7')
      band(ctx,project,edge,97.8,2.8,opened>.95?'#ffcb64':'#97a3be')
      band(ctx,project,edge,89,1.8,'#fff8b9')
      for (let i=0; i<3; i++) {
        const at = start+sweep*(.25+.25*i)
        jewel(ctx,...polar(project,at,97),i===1?19:9,at+Math.PI/2,brass)
      }
    }
    // A gilded finial and a second, freely gimballed dial.
    jewel(ctx,...polar(frame,-Math.PI/2,109),23,0,brass)
    const dial = plane(.92*sin(t*.63+p*3)*(1-ready),.38*cos(t*.44),t*.1)
    for (let i=0;i<4;i++) {
      const at = i*Math.PI/2-orbit
      band(ctx,dial,arc(at+.08,Math.PI/2-.16,dialEdge),69,3.1,brass)
      jewel(ctx,...polar(dial,at,69),9,at+Math.PI/2,brass)
    }
    band(ctx,ecliptic,front,158,2,brass)
    band(ctx,ecliptic,front,156,1.1,'#fffbd6')
    for (const angle of [t*.95+1.4, t*.95+Math.PI+1.4]) {
      const [sx,sy] = polar(ecliptic,angle,157)
      glow(ctx,sx,sy,24,24,'#ffcd71')
      star(ctx,sx,sy,9,13,'#fffde9')
    }
    const heat = .9+.08*sin(t*2.85)+pulse*.45+ready*.62
    glow(ctx,0,0,68*heat,76*heat,'#ffbb51',.85)
    glow(ctx,0,0,Math.min(220,138*heat),5*heat,'#fff6b9',.9)
    glow(ctx,0,0,7*heat,Math.min(173,128*heat),'#fff6b9',energy)
    ctx.save()
    ctx.scale(heat,heat)
    ctx.rotate(t*.14)
    star(ctx,0,0,21,21,'#ffdf85')
    ctx.restore()
    star(ctx,0,0,28*heat,51*heat,'#ffdf80')
    star(ctx,0,0,24*heat,47*heat,'#fffff4')
    glow(ctx,0,0,29*heat,29*heat,'#ffffee')
    const k = radius/100
    const start = x-230*k
    out.drawImage(tile,0,0,tile.width,284*density,start,water-284*k,460*k,284*k)
    // Short discontinuous strips break up the reflection near the viewer.
    out.save()
    for(let i=0; i<12; i++) {
      const g = i/12
      const dx = (sin(i*5+t*3)+.6*sin(i*2-t*3.7))*g*18*k
      out.globalAlpha = .36*(1-g)**1.4
      out.drawImage(tile,0,(264-20*i)*density,tile.width,20*density,start+dx,water+10*k*i,460*k,10*k+.4)
    }
    out.restore()
  }
}
