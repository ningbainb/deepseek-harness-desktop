// The whale, pointer star and its wake all live in the moving meter-tip
// coordinate system. Measure only on resize; no layout reads while swimming.
const clamp = x => Math.min(1, Math.max(0, x))
const ease = x => clamp(x) ** 2 * (3 - 2 * clamp(x))
const mix = (a,b,t) => a + (b-a)*t

export function mountGuide(meter, interactive, wake, signal) {
  const stage = meter.closest('.launch-screen')
  const tip = meter.querySelector('.meter-tip')
  const whale = tip.querySelector('svg')
  const star = tip.querySelector('.wish')
  const trail = Array.from({ length: 10 }, () => {
    const point = document.createElement('i')
    point.className = 'spark'
    tip.appendChild(point)
    return point
  })
  const ripple = document.createElement('i')
  ripple.className = 'water-ring'
  ripple.setAttribute('aria-hidden', 'true')
  stage.appendChild(ripple)
  let bounds, h, heroX, headY
  let patAt = -Infinity, side = 1, wave
  function measure() {
    bounds = meter.getBoundingClientRect()
    h = tip.querySelector('canvas').getBoundingClientRect().height / 1.6
  }
  const observer = new ResizeObserver(measure)
  observer.observe(stage)
  signal.addEventListener('abort', () => observer.disconnect(), { once:true })
  measure()

  let pointer, trip, x, y, previous = 0
  let lookX = 0, lookY = 0, facing = -1
  const place = (node,dx,dy,transform = '') => {
    node.style.transform = `translate3d(${dx}px,${dy}px,0) translate(-50%,-50%) ${transform}`
  }
  const setMode = mode => {
    if (!mode) delete stage.dataset.catch
    else if (stage.dataset.catch !== mode) stage.dataset.catch = mode
  }
  function hideTrail() {
    if (trail[0].hidden) return
    for (const dot of trail) {
      dot.hidden = true
      dot.x = dot.y = undefined
    }
  }
  function reset() {
    trip = pointer = undefined
    patAt = -Infinity
    wave?.cancel()
    delete stage.dataset.pat
    x = y = undefined
    lookX = lookY = 0
    setMode()
    whale.style.removeProperty('transform')
    star.hidden = true
    hideTrail()
  }
  reset()
  function point(event) {
    if (!interactive() || event.isPrimary === false) return
    const now = performance.now()
    const resting = !pointer || now - pointer.at > 1900
    pointer = { x:event.clientX, y:event.clientY, at:now }
    if (resting) wake()
  }
  stage.addEventListener('pointermove',point,{ passive:true,signal })
  stage.addEventListener('pointerleave',() => { pointer = undefined },{signal})
  stage.addEventListener('pointerdown', event => {
    if (!interactive() || event.button !== 0 || !event.isPrimary) return
    point(event)
    if (Math.hypot(pointer.x-heroX, pointer.y-headY) < .31*h) {
      patAt = pointer.at
      side = pointer.x < heroX ? 1 : -1
      stage.dataset.pat = 'true'
      trip = undefined
      setMode()
      wake()
      return
    }
    const sea = stage.getBoundingClientRect()
    if (pointer.y > sea.top+.57*sea.height) {
      ripple.style.left = (pointer.x-sea.left)+'px'
      ripple.style.top = (pointer.y-sea.top)+'px'
      wave?.cancel()
      wave = ripple.animate([
        { transform:'translate(-50%,-50%) scale(.1)', opacity:1 },
        { transform:'translate(-50%,-50%) scale(1)', opacity:0 },
      ], { duration:950, easing:'ease-out' })
    }
    const distance = Math.hypot(x - pointer.x, y - pointer.y)
    const duration = Math.max(330,Math.min(620,distance*.32 + 280)) || 380
    trip = { ...pointer, startX:x, startY:y, duration }
    setMode('out')
    wake()
  },{passive:true,signal})

  function update(now, position, lift) {
    const baseX = bounds.left + bounds.width*position/100
    const baseY = bounds.top + bounds.height/2
    heroX = baseX
    headY = baseY-h*(.62+lift)
    const petTime = now-patAt
    const pat = ease(petTime/120)*(1-ease((petTime-290)/400))
    if (petTime > 700 && stage.dataset.pat) delete stage.dataset.pat
    const dt = Math.min(.1,Math.max(0,(now-previous)/1000))
    previous = now
    const bob = Math.sin(now*.003)
    const homeX = baseX + h*(.456+.035*Math.cos(now*.0027))
    const homeY = baseY - h*(.34+.072*bob+lift*.45)
    let aimX = homeX, aimY = homeY
    const attention = pointer ? ease((2200-(now-pointer.at))/480) : 0
    let wishX, wishY, shine = petTime < 800 ? 0 : attention
    let reach = 0, joy = 0, caught = false
    if (attention && !trip) {
      wishX = pointer.x
      wishY = pointer.y
      aimX += Math.tanh((wishX-homeX)/h)*h*.18*attention
      aimY += Math.tanh((wishY-homeY)/h)*h*.23*attention
    }
    if (trip) {
      const t = (now-trip.at)/trip.duration
      const back = ease(t-1)
      const rise = ease(t)
      const age = now-trip.at-2*trip.duration
      const handX = baseX-.235*h, handY = baseY-(.516+lift)*h
      if (age > 700) {
        trip = pointer = undefined
        setMode()
        shine = 0
      } else {
        caught = age >= 0 && stage.dataset.catch !== 'caught'
        setMode(t < 1 ? 'out' : age < 0 ? 'back' : 'caught')
        const arc = Math.sin(Math.PI*clamp(t))
        const returnArc = Math.sin(Math.PI*clamp(t-1))
        const dive = ease(age/540)
        aimX = mix(mix(trip.startX ?? homeX,trip.x,rise),handX,back)
        aimY = mix(mix(trip.startY ?? homeY,trip.y,rise),handY,back)
        aimY -= Math.min(h*.84,aimY-35)*(arc*.58+returnArc*.95)
        aimX = mix(aimX,homeX,dive)
        aimY = mix(aimY,homeY,dive) - Math.sin(Math.PI*dive)*h*.82
        wishX = t < 1 ? trip.x : age < 0 ? aimX : mix(handX,baseX,ease(age/435))
        wishY = t < 1 ? trip.y : age < 0 ? aimY-12 : mix(handY,baseY-h*.415,ease(age/435))
        shine = 1-ease((age-240)/230)
        reach = ease((age+350)/290)*(1-ease((age-135)/400))
        joy = ease((age+50)/130)*(1-ease((age-340)/310))
      }
    }
    const prevX = x ?? homeX
    x = trip ? aimX : mix(prevX,aimX,1-Math.exp(-dt*18))
    y = trip ? aimY : mix(y ?? homeY,aimY,1-Math.exp(-dt*16))
    if (trip) {
      if (Math.abs(x-prevX) > .3) facing = x>prevX ? -1 : 1
    } else facing = -1
    const angle = .14*bob + (trip ? .34*Math.sin((now-trip.at)/trip.duration*6.28) : 0)
    place(whale,x-baseX,y-baseY,`rotate(${angle}rad) scaleX(${facing})`)
    const hidden = shine <= 0
    if (star.hidden !== hidden) star.hidden = hidden
    if (shine > 0) place(star,wishX-baseX,wishY-baseY,`scale(${shine})`)
    if (trip) {
      const followTrail = 1-Math.exp(-dt*24)
      let tx = x, ty = y
      for (let i=0; i<trail.length; i++) {
        const dot = trail[i]
        if (dot.hidden) dot.hidden = false
        dot.x = mix(dot.x ?? tx,tx,followTrail)
        dot.y = mix(dot.y ?? ty,ty,followTrail)
        tx = dot.x
        ty = dot.y
        place(dot,tx-baseX,ty-baseY+Math.sin(now*.01+i)*i*.7,`scale(${1-i*.085})`)
      }
    } else hideTrail()
    const focusX = trip ? x : pointer?.x ?? homeX
    const focusY = trip ? y : pointer?.y ?? homeY
    const watch = trip ? 1-joy : attention*(1-pat)
    const follow = 1-Math.exp(-dt*10)
    lookX = mix(lookX, Math.tanh((focusX-baseX)/h)*watch,follow)
    lookY = mix(lookY, Math.tanh((focusY-baseY+h*(.62+lift))/h)*watch,follow)
    return { lookX, lookY, reach, joy:Math.max(joy,pat), pat:side*pat, caught, active:!!trip || attention > 0 || pat>0 }
  }
  return { update, reset }
}
