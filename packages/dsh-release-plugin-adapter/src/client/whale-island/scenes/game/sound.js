// One original island theme, written as an eight-beat grid per bar.
// The low, middle and high voices use the same soft plucked-string sample.
const score = [
  [50,57,66,  73,74,78],
  [49,57,64,  76,73, 0],
  [47,54,62,   0,69,73],
  [43,50,59,  74, 0, 0],
  [42,50,57,   0,66,69],
  [40,52,59,  71,74,76],
  [45,52,61,  73, 0,69],
  [50,57,66,   0, 0, 0],
  [43,50,59,  71,74,78],
  [45,52,61,  76, 0,73],
  [47,54,62,  74,69,66],
  [42,49,57,   0, 0, 0],
  [43,50,59,  69,71,74],
  [40,47,59,  76,74,71],
  [45,52,61,   0,69,73],
  [50,57,66,  74, 0, 0]
]
const barLength = 3.36

function makeSamples(ctx) {
  const rate = 18000
  const string = ctx.createBuffer(1, rate*2, rate)
  const p = string.getChannelData(0)
  for (let i=0; i<p.length; i++) {
    const t = i/rate
    const a = 2*Math.PI*293.6648*t
    const attack = 1-Math.exp(-300*t)
    p[i] = attack * (.74*Math.sin(a)*Math.exp(-2.95*t)
      + .20*Math.sin(a*2.003)*Math.exp(-6*t)
      + .13*Math.sin(a*4.012)*Math.exp(-14*t))
  }
  const noise = ctx.createBuffer(1, rate*4, rate)
  const samples = noise.getChannelData(0)
  let seed = 7901
  for (let i=0; i<samples.length; i++) {
    seed = Math.imul(1664525,seed) + 1013904223 | 0
    samples[i] = seed / 2147483648
  }
  return { string, noise }
}

function startSurf(ctx, output, noise) {
  const surf = ctx.createBufferSource()
  surf.buffer = noise
  surf.loop = true
  const filter = ctx.createBiquadFilter()
  filter.type = 'bandpass'
  filter.frequency.value = 470
  filter.Q.value = .76
  const swell = ctx.createGain()
  swell.gain.value = .016
  const tide = ctx.createOscillator()
  const depth = ctx.createGain()
  tide.frequency.value = .094
  depth.gain.value = .011
  tide.connect(depth).connect(swell.gain)
  surf.connect(filter).connect(swell).connect(output)
  tide.start()
  surf.start()
}

export function soundscape() {
  let ctx, output, samples, timer
  let enabled = true, paused = false, unlocked = false
  let nextBar = 0, bar = 0
  const effects = new Set()
  const last = new Map()

  function track(source) {
    effects.add(source)
    source.onended = () => effects.delete(source)
  }

  function pluck(key, at, volume, music=false) {
    const note = ctx.createBufferSource()
    note.buffer = samples.string
    note.playbackRate.value = 2 ** ((key-62)/12)
    const gain = ctx.createGain()
    gain.gain.value = volume
    note.connect(gain).connect(output)
    if (!music) track(note)
    note.start(at)
  }

  // Queue an entire bar at once. Web Audio keeps the beat without a frame loop.
  function schedule() {
    timer = undefined
    if (!enabled || paused || ctx.state !== 'running') return
    const now = ctx.currentTime
    if (nextBar < now+.6) {
      nextBar = Math.max(now+.025, nextBar)
      const notes = score[bar % score.length]
      const offsets = bar%2 ? [0,3,5,1,4,7] : [0,2,5,.5,3.5,6]
      const levels = [.040,.026,.023,.030,.026,.022]
      notes.forEach((n,i) => {
        if (n) pluck(n, nextBar+offsets[i]*barLength/8, levels[i], true)
      })
      bar++
      nextBar += barLength
    }
    timer = setTimeout(schedule, Math.max(50, (nextBar-now-.45)*1000))
  }

  function sync() {
    if (!enabled || paused || ctx.state !== 'running') {
      clearTimeout(timer)
      timer = undefined
    } else if (timer === undefined) {
      output.gain.setTargetAtTime(.60, ctx.currentTime, .034)
      schedule()
    }
  }

  function unlock() {
    unlocked = true
    if (!enabled || paused || timer !== undefined) return
    try {
      if (!ctx) {
        const Audio = globalThis.AudioContext || globalThis.webkitAudioContext
        if (!Audio) return
        ctx = new Audio()
        output = ctx.createGain()
        output.gain.value = 0
        output.connect(ctx.destination)
        samples = makeSamples(ctx)
        startSurf(ctx, output, samples.noise)
        ctx.onstatechange = sync
      }
      ctx.resume().then(sync).catch(() => {})
    } catch {
      // Some embedded browsers expose Web Audio but deny context creation.
      ctx?.close?.().catch(() => {})
      ctx = undefined
      enabled = false
    }
  }

  function reconcile() {
    if (!unlocked) return
    if (enabled && !paused) return unlock()
    if (!ctx) return
    sync()
    const now = ctx.currentTime
    output.gain.cancelScheduledValues(now)
    output.gain.setValueAtTime(0, now)
    for (const source of effects) {
      try { source.stop(now) } catch {}
    }
    effects.clear()
    last.clear()
    ctx.suspend().catch(() => {})
  }

  function toggle(on) {
    enabled = Boolean(on)
    if (enabled) unlock()
    else reconcile()
  }

  function suspend(value) {
    paused = Boolean(value)
    reconcile()
  }

  function glide(from, to, duration, level, noisy=false) {
    const t = ctx.currentTime
    const gain = ctx.createGain()
    gain.gain.setValueAtTime(0,t)
    gain.gain.linearRampToValueAtTime(level,t+duration*.18)
    gain.gain.exponentialRampToValueAtTime(.0001,t+duration)
    gain.connect(output)
    let source, pitch
    if (noisy) {
      source = ctx.createBufferSource()
      source.buffer = samples.noise
      const filter = ctx.createBiquadFilter()
      filter.type = 'bandpass'
      filter.Q.value = .84
      source.connect(filter).connect(gain)
      pitch = filter.frequency
    } else {
      source = ctx.createOscillator()
      source.connect(gain)
      pitch = source.frequency
    }
    pitch.setValueAtTime(from,t)
    pitch.exponentialRampToValueAtTime(to,t+duration)
    track(source)
    source.start(t)
    source.stop(t+duration)
  }

  function play(event) {
    if (!ctx || !enabled || paused || !samples || ctx.state === 'closed') return
    const t = ctx.currentTime
    if (t-(last.get(event) ?? -1) < .075) return
    last.set(event,t)
    const run = (keys, gap, volume, offset=0) => {
      keys.forEach((n,i) => pluck(n,t+offset+i*gap,volume))
    }
    switch (event) {
      case 'jump':
        glide(305,750,.21,.078)
        pluck(74,t+.095,.044)
        break
      case 'swing':
        glide(1800,410,.245,.29,true)
        glide(480,170,.13,.043)
        break
      case 'catch': run([74,78,81],.066,.124); break
      case 'discover': run([69,74,76,81,86],.097,.101,.15); break
      case 'complete':
        run([50,57,62,66],.068,.11,.15)
        run([69,74,78,81,86],.145,.128,.48)
        break
      case 'warp':
        glide(260,1175,.55,.05)
        run([62,69,74,78,81,86],.082,.088)
        break
      case 'open': run([76,81],.064,.072); break
      case 'close': run([76,71],.058,.062); break
      case 'miss': glide(290,175,.17,.057); break
      case 'combo': run([83,86],.069,.087,.095); break
    }
  }

  function dispose() {
    enabled = false
    clearTimeout(timer)
    effects.clear()
    last.clear()
    if (ctx) {
      ctx.onstatechange = null
      ctx.close().catch(() => {})
    }
  }

  return { unlock, toggle, suspend, play, dispose }
}
