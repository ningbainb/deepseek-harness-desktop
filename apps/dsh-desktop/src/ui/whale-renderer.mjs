import { computeWhalePose, OFFICIAL_WHALE_PATH } from './whale-particles.mjs'

const MASK_WIDTH = 720
const MASK_HEIGHT = 720
const GRID_STEP = 5
const GRID_SIZE = MASK_WIDTH / GRID_STEP // 144

function createRandom(seed = 0x5d51) {
  let value = seed >>> 0
  return () => {
    value = (value * 1664525 + 1013904223) >>> 0
    return value / 0x100000000
  }
}

function easeOut(value) {
  const bounded = Math.max(0, Math.min(1, value))
  return 1 - (1 - bounded) ** 3
}

// Sample the logo directly on the sculpture grid. Only the alpha channel
// is needed to build the distance field and preserve the eye and fins.
function rasterizeMask(pathData) {
  const canvas = new OffscreenCanvas(GRID_SIZE, GRID_SIZE)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  ctx.scale(GRID_SIZE / 50, GRID_SIZE / 50)
  ctx.fill(new Path2D(pathData), 'evenodd')
  const rgba = ctx.getImageData(0, 0, GRID_SIZE, GRID_SIZE).data
  const mask = new Uint8Array(GRID_SIZE * GRID_SIZE)
  for (let i = 0; i < mask.length; i++) mask[i] = rgba[i * 4 + 3] >= 128 ? 1 : 0
  return mask
}

const ISO_LEVELS = [0.08, 0.22, 0.38, 0.56, 0.74, 0.90]

function createBrandLogoSculpture() {
  const subpaths = OFFICIAL_WHALE_PATH.split('Z').filter(Boolean).map(segment => `${segment}Z`)
  const volumePath = subpaths.slice(0, 2).join('')
  const volInside = rasterizeMask(volumePath)
  const detailInside = rasterizeMask(OFFICIAL_WHALE_PATH)
  const random = createRandom()
  const n = GRID_SIZE
  const dist = new Float32Array(n * n)
  for (let i = 0; i < dist.length; i++) {
    if (volInside[i]) dist[i] = Infinity
  }

  // Approximate distance to the silhouette with two chamfer passes.
  const SQRT2 = Math.SQRT2
  for (let gy = 0; gy < n; gy += 1) {
    for (let gx = 0; gx < n; gx += 1) {
      const idx = gy * n + gx
      if (!volInside[idx]) continue
      let d = dist[idx]
      if (gx > 0) d = Math.min(d, dist[idx - 1] + 1)
      if (gy > 0) d = Math.min(d, dist[idx - n] + 1)
      if (gx > 0 && gy > 0) d = Math.min(d, dist[idx - n - 1] + SQRT2)
      if (gx + 1 < n && gy > 0) d = Math.min(d, dist[idx - n + 1] + SQRT2)
      dist[idx] = d
    }
  }

  let maxDist = 1
  for (let gy = n - 1; gy >= 0; gy -= 1) {
    for (let gx = n - 1; gx >= 0; gx -= 1) {
      const idx = gy * n + gx
      if (!volInside[idx]) continue
      let d = dist[idx]
      if (gx + 1 < n) d = Math.min(d, dist[idx + 1] + 1)
      if (gy + 1 < n) d = Math.min(d, dist[idx + n] + 1)
      if (gx + 1 < n && gy + 1 < n) d = Math.min(d, dist[idx + n + 1] + SQRT2)
      if (gx > 0 && gy + 1 < n) d = Math.min(d, dist[idx + n - 1] + SQRT2)
      dist[idx] = d
      if (d > maxDist) maxDist = d
    }
  }

  // Smooth depth without bleeding outside the silhouette.
  let smooth = dist
  let scratch = new Float32Array(n * n)
  for (let pass = 0; pass < 3; pass += 1) {
    for (let gy = 0; gy < n; gy += 1) {
      for (let gx = 0; gx < n; gx += 1) {
        const idx = gy * n + gx
        if (!volInside[idx]) {
          scratch[idx] = 0
          continue
        }
        let sum = 0
        let count = 0
        for (let dy = -1; dy <= 1; dy += 1) {
          const ny = gy + dy
          if (ny < 0 || ny >= n) continue
          for (let dx = -1; dx <= 1; dx += 1) {
            const nx = gx + dx
            if (nx < 0 || nx >= n) continue
            sum += smooth[ny * n + nx]
            count += 1
          }
        }
        scratch[idx] = sum / count
      }
    }
    const tmp = smooth
    smooth = scratch
    scratch = tmp
  }

  const zField = new Float32Array(n * n)
  for (let gy = 0; gy < n; gy += 1) {
    for (let gx = 0; gx < n; gx += 1) {
      const idx = gy * n + gx
      if (!volInside[idx]) continue
      const sampleX = gx * GRID_STEP + 2
      const t = Math.min(1, smooth[idx] / maxDist)
      const tailWeight = Math.max(0, Math.min(1, (sampleX - 470) / 190))
      zField[idx] = (24 + Math.sqrt(Math.max(0, 1 - (1 - t) ** 2)) * 155) * (1 - tailWeight * 0.25)
    }
  }

  const normalAt = (gx, gy) => {
    const idx = gy * n + gx
    const zLeft = gx > 0 ? zField[idx - 1] : 0
    const zRight = gx + 1 < n ? zField[idx + 1] : 0
    const zUp = gy > 0 ? zField[idx - n] : 0
    const zDown = gy + 1 < n ? zField[idx + n] : 0
    const dzdx = (zRight - zLeft) / (2 * GRID_STEP)
    const dzdy = (zDown - zUp) / (2 * GRID_STEP)
    const invLen = 1 / Math.hypot(-dzdx, -dzdy, 1)
    return {
      nx: -dzdx * invLen,
      ny: -dzdy * invLen,
      nz: invLen,
    }
  }

  const particles = []
  const makeParticle = (fields) => {
    particles.push({
      x: 0,
      y: 0,
      z: 0,
      nx: 0,
      ny: 0,
      nz: 1,
      size: 0.7,
      baseAlpha: 0.5,
      spark: false,
      isContour: false,
      isOrbit: false,
      tailWeight: 0,
      finWeight: 0,
      angle: 0,
      radiusOffset: 0,
      yJitter: 0,
      speed: 0,
      phase: random() * Math.PI * 2,
      delay: 0,
      ox: 0,
      oy: 0,
      drawX: 0,
      drawY: 0,
      drawRadius: 0,
      ...fields,
    })
  }

  // Sample the side wall and contour lines.
  let sideWallCount = 0
  let topoCount = 0
  for (let gy = 0; gy < n; gy += 1) {
    for (let gx = 0; gx < n; gx += 1) {
      const idx = gy * n + gx
      if (!detailInside[idx]) continue

      const leftOut = gx === 0 || !detailInside[idx - 1]
      const rightOut = gx + 1 >= n || !detailInside[idx + 1]
      const upOut = gy === 0 || !detailInside[idx - n]
      const downOut = gy + 1 >= n || !detailInside[idx + n]
      const isEdge = leftOut || rightOut || upOut || downOut

      const x = gx * GRID_STEP + 2
      const y = gy * GRID_STEP + 2
      const t = Math.min(1, smooth[idx] / maxDist)
      const zRadius = zField[idx]
      const tailWeight = Math.max(0, Math.min(1, (x - 470) / 170))
      const finWeight = Math.max(0, 1 - Math.abs(x - 302) / 88) * Math.max(0, Math.min(1, (y - 258) / 78))

      if (isEdge) {
        const internalCutout = volInside[idx] === 1 && (
          (leftOut && gx > 0 && volInside[idx - 1])
          || (rightOut && gx + 1 < n && volInside[idx + 1])
          || (upOut && gy > 0 && volInside[idx - n])
          || (downOut && gy + 1 < n && volInside[idx + n])
        )
        let rimNx = (rightOut ? 1 : 0) - (leftOut ? 1 : 0)
        let rimNy = (downOut ? 1 : 0) - (upOut ? 1 : 0)
        const rimLen = Math.hypot(rimNx, rimNy, 0.35) || 1
        rimNx /= rimLen
        rimNy /= rimLen
        const rimNz = 0.35 / rimLen

        const zLayers = internalCutout
          ? [zRadius * 0.72, zRadius * 0.84, zRadius * 0.96]
          : [-18, -9, 0, 9, 18]

        for (let zi = 0; zi < zLayers.length; zi += 1) {
          if (sideWallCount >= 1220 && zi % 2 === 1) continue
          const zVal = zLayers[zi]
          makeParticle({
            x: x + (random() - 0.5) * 1.8,
            y: y + (random() - 0.5) * 1.8,
            z: zVal,
            nx: rimNx,
            ny: rimNy,
            nz: internalCutout ? 0.85 : (zVal >= 0 ? rimNz : -rimNz),
            size: zi === zLayers.length - 1 ? 0.86 + random() * 0.52 : 0.68 + random() * 0.45,
            baseAlpha: zi === zLayers.length - 1 ? 0.74 + random() * 0.24 : 0.50 + random() * 0.26,
            spark: zi === zLayers.length - 1 && random() < 0.14,
            isContour: true,
            tailWeight,
            finWeight,
            delay: random() * 0.62,
          })
          sideWallCount += 1
        }
        continue
      }

      let onIsoBand = false
      for (let li = 0; li < ISO_LEVELS.length; li += 1) {
        if (Math.abs(t - ISO_LEVELS[li]) < 0.025) {
          onIsoBand = true
          break
        }
      }
      if (onIsoBand && topoCount < 1550) {
        const { nx, ny, nz } = normalAt(gx, gy)
        makeParticle({
          x: x + (random() - 0.5) * 1.4,
          y: y + (random() - 0.5) * 1.4,
          z: zRadius,
          nx,
          ny,
          nz,
          size: 0.74 + random() * 0.48,
          baseAlpha: 0.62 + random() * 0.28,
          spark: random() < 0.09,
          isContour: true,
          tailWeight,
          finWeight,
          delay: 0.08 + random() * 0.64,
        })
        topoCount += 1

        if (t > 0.14 && random() < 0.52) {
          makeParticle({
            x: x + (random() - 0.5) * 1.4,
            y: y + (random() - 0.5) * 1.4,
            z: -zRadius,
            nx,
            ny,
            nz: -nz,
            size: 0.52 + random() * 0.44,
            baseAlpha: 0.26 + random() * 0.22,
            spark: false,
            isContour: true,
            tailWeight,
            finWeight,
            delay: 0.12 + random() * 0.65,
          })
          topoCount += 1
        }
      }
    }
  }

  // Keep most of the surface points on the visible side.
  let surfaceCount = 0
  let guard = 0
  while (surfaceCount < 2200 && guard < 24000) {
    guard += 1
    const px = Math.floor(random() * MASK_WIDTH)
    const py = Math.floor(random() * MASK_HEIGHT)
    const gx = Math.max(0, Math.min(n - 1, Math.round((px - 2) / GRID_STEP)))
    const gy = Math.max(0, Math.min(n - 1, Math.round((py - 2) / GRID_STEP)))
    const idx = gy * n + gx
    if (!detailInside[idx] || !volInside[idx]) continue

    const isFront = random() < 0.68
    const zRadius = zField[idx]
    const { nx, ny, nz } = normalAt(gx, gy)
    const tailWeight = Math.max(0, Math.min(1, (px - 470) / 170))
    const finWeight = Math.max(0, 1 - Math.abs(px - 302) / 88) * Math.max(0, Math.min(1, (py - 258) / 78))

    makeParticle({
      x: px,
      y: py,
      z: isFront ? zRadius * (0.88 + 0.12 * random()) : -zRadius * (0.88 + 0.12 * random()),
      nx,
      ny,
      nz: isFront ? nz : -nz,
      size: isFront ? 0.48 + random() * 0.78 : 0.40 + random() * 0.62,
      baseAlpha: isFront ? 0.36 + random() * 0.36 : 0.22 + random() * 0.24,
      spark: random() < (isFront ? 0.065 : 0.025),
      isContour: false,
      tailWeight,
      finWeight,
      delay: random() * 0.75,
    })
    surfaceCount += 1
  }

  // Orbit points share the whale depth buffer.
  for (let i = 0; i < 480; i += 1) {
    makeParticle({
      isOrbit: true,
      angle: (i / 480) * Math.PI * 2 + (random() - 0.5) * 0.08,
      radiusOffset: (random() - 0.5) * 44,
      yJitter: (random() - 0.5) * 26,
      speed: 0.22 + random() * 0.08,
      size: 0.42 + random() * 0.85,
      baseAlpha: 0.32 + random() * 0.46,
      spark: random() < 0.16,
      delay: 0.2 + random() * 0.65,
    })
  }

  const floorParticles = Array.from({ length: 220 }, () => ({
    angle: random() * Math.PI * 2,
    radius: 55 + Math.pow(random(), 0.7) * 275,
    size: 0.45 + random() * 0.9,
    alpha: 0.14 + random() * 0.24,
    phase: random() * Math.PI * 2,
    speed: 0.35 + random() * 0.45,
  }))

  const sampleZ = (x, y) => {
    const gx = Math.max(0, Math.min(n - 1, Math.round((x - 2) / GRID_STEP)))
    const gy = Math.max(0, Math.min(n - 1, Math.round((y - 2) / GRID_STEP)))
    return zField[gy * n + gx]
  }

  return { particles, floorParticles, sampleZ }
}

// Key and rim light directions.
const L1_LEN = Math.hypot(-0.45, -0.68, 0.58)
const L1X = -0.45 / L1_LEN
const L1Y = -0.68 / L1_LEN
const L1Z = 0.58 / L1_LEN

const L2_LEN = Math.hypot(0.62, -0.45, 0.64)
const L2X = 0.62 / L2_LEN
const L2Y = -0.45 / L2_LEN
const L2Z = 0.64 / L2_LEN

const DARK_PALETTE = [
  'rgb(22, 64, 134)',
  'rgb(38, 106, 184)',
  'rgb(58, 148, 214)',
  'rgb(84, 182, 236)',
  'rgb(120, 210, 248)',
  'rgb(164, 232, 255)',
  'rgb(240, 252, 255)',
]

const LIGHT_BACK_PALETTE = [
  'rgb(176, 214, 254)',
  'rgb(160, 202, 252)',
  'rgb(142, 192, 252)',
  'rgb(126, 180, 250)',
  'rgb(112, 168, 248)',
  'rgb(96, 158, 246)',
  'rgb(77, 146, 242)',
]

const LIGHT_FRONT_PALETTE = [
  'rgb(22, 52, 146)',
  'rgb(29, 78, 216)',
  'rgb(37, 99, 235)',
  'rgb(59, 130, 246)',
  'rgb(21, 115, 211)',
  'rgb(12, 119, 194)',
  'rgb(8, 107, 172)',
]

const DEPTH_SLICES = 6
const COLOR_COUNT = 7
const ALPHA_LEVELS = 6

const ORBIT_TILT_X = 0.38
const ORBIT_TILT_Z = -0.26
const COS_OTX = Math.cos(ORBIT_TILT_X)
const SIN_OTX = Math.sin(ORBIT_TILT_X)
const COS_OTZ = Math.cos(ORBIT_TILT_Z)
const SIN_OTZ = Math.sin(ORBIT_TILT_Z)

const orbit = {}
function orbitLocal3D(angle, rx, rz, yJitter) {
  const ox = Math.cos(angle) * rx
  const oz = Math.sin(angle) * rz
  const oy = yJitter
  const y1 = oy * COS_OTX - oz * SIN_OTX
  const z1 = oy * SIN_OTX + oz * COS_OTX
  const x2 = ox * COS_OTZ - y1 * SIN_OTZ
  const y2 = ox * SIN_OTZ + y1 * COS_OTZ
  orbit.x = x2
  orbit.y = y2
  orbit.z = z1
  return orbit
}

const LIGHT_DEPTH = [0.36, 0.48, 0.64, 1.06, 1.22, 1.38]
const DARK_DEPTH = [0.32, 0.46, 0.64, 1.04, 1.21, 1.36]

// The worker owns the scene. A transferred frame leaves the surface clear
// for the next draw, with no pixel reads or particle work in the renderer.
function createScene() {
  const surface = new OffscreenCanvas(1, 1)
  const context = surface.getContext('2d')
  const { particles, floorParticles, sampleZ } = createBrandLogoSculpture()
  const sliceBuckets = Array.from(
    { length: DEPTH_SLICES },
    () => Array.from({ length: COLOR_COUNT * ALPHA_LEVELS }, () => []),
  )
  const sparkGlows = []
  const orbitArcPoints = Array.from({ length: 97 }, () => ({}))
  const random = createRandom(0x1eaf)
  const ambient = Array.from({ length: 96 }, () => ({
    x: random(),
    y: random(),
    z: 0.35 + random() * 0.65,
    size: 0.4 + random() * 1.2,
    speed: 0.08 + random() * 0.18,
    phase: random() * Math.PI * 2,
  }))
  const breathBubbles = Array.from({ length: 11 }, () => ({
    delay: random(),
    drift: 0.55 + random() * 0.9,
    size: 0.55 + random() * 1.35,
    phase: random() * Math.PI * 2,
  }))
  const pointer = { x: 0, y: 0, vx: 0, vy: 0, active: false }
  const parallax = { x: 0, y: 0 }
  const ripples = []
  // Reuse one projection for points consumed immediately. Only the
  // orbit needs separate coordinates for its second pass.
  const projected = {}

  const drawBuckets = (buckets, palette, compositeOp) => {
    context.globalCompositeOperation = compositeOp
    for (let colorKey = 0; colorKey < COLOR_COUNT; colorKey += 1) {
      context.fillStyle = palette[colorKey]
      for (let alphaKey = 0; alphaKey < ALPHA_LEVELS; alphaKey += 1) {
        const bucket = buckets[colorKey * ALPHA_LEVELS + alphaKey]
        if (bucket.length === 0) continue
        context.globalAlpha = (alphaKey + 0.65) / ALPHA_LEVELS
        context.beginPath()
        for (let entry = 0; entry < bucket.length; entry += 1) {
          const particle = particles[bucket[entry]]
          context.moveTo(particle.drawX + particle.drawRadius, particle.drawY)
          context.arc(particle.drawX, particle.drawY, particle.drawRadius, 0, Math.PI * 2)
        }
        context.fill()
        bucket.length = 0
      }
    }
    context.globalAlpha = 1
  }

  return ({ width, height, ratio, offset, light, elapsed, left, top, pointer: cursor, ripples: clicks }) => {
    const w = Math.max(1, Math.round((width - offset) * ratio))
    const h = Math.max(1, Math.round(height * ratio))
    if (surface.width !== w) surface.width = w
    if (surface.height !== h) surface.height = h
    context.setTransform(ratio, 0, 0, ratio, -offset * ratio, 0)
    if (cursor) {
      const x = cursor.x - left
      const y = cursor.y - top
      if (pointer.active) {
        pointer.vx = (pointer.vx + Math.max(-70, Math.min(70, x - pointer.x))) * 0.5
        pointer.vy = (pointer.vy + Math.max(-70, Math.min(70, y - pointer.y))) * 0.5
      }
      pointer.x = x
      pointer.y = y
    }
    pointer.active = !!cursor
    for (const click of clicks) ripples.push({ x: click.x - left, y: click.y - top, at: elapsed })
    while (ripples.length > 6 || (ripples.length && elapsed - ripples[0].at > 1.2)) ripples.shift()

    const stageX = width * (width < 1180 ? 0.745 : 0.735)
    const stageY = height * 0.45
    if (!parallax.x && !parallax.y) {
      parallax.x = stageX
      parallax.y = stageY
    }
    const followX = pointer.active ? pointer.x : stageX
    const followY = pointer.active ? pointer.y : stageY
    parallax.x += (followX - parallax.x) * 0.075
    parallax.y += (followY - parallax.y) * 0.075
    const driftX = parallax.x - stageX
    const driftY = parallax.y - stageY
    pointer.vx *= 0.88
    pointer.vy *= 0.88

    context.globalCompositeOperation = light ? 'source-over' : 'lighter'

    context.fillStyle = light ? 'rgb(59, 130, 246)' : 'rgb(77, 164, 218)'
    context.globalAlpha = light ? 0.11 : 0.085
    context.beginPath()
    for (const mote of ambient) {
      const x = mote.x * width + Math.sin(elapsed * mote.speed + mote.phase) * 14 * mote.z + driftX * 0.55 * mote.z
      const rawY = mote.y * height - elapsed * 3 * mote.speed * mote.z
      const y = (((rawY % height) + height) % height) + driftY * 0.55 * mote.z
      const r = mote.size * (0.75 + mote.z * 0.45)
      context.moveTo(x + r, y)
      context.arc(x, y, r, 0, Math.PI * 2)
    }
    context.fill()
    context.globalAlpha = 1

    const whaleWidth = Math.min(width * 0.36, height * 0.56, 540)
    const scale = whaleWidth / MASK_WIDTH
    const pose = computeWhalePose(elapsed, width, height)
    const centerX = stageX + (pose.centerX - width * 0.765) * 0.5 + driftX * 0.06
    const centerY = stageY + (pose.centerY - height * 0.415) * 0.5 + driftY * 0.06

    const yaw = 0.34 + Math.sin(elapsed * 0.36) * 0.14 + Math.max(-0.42, Math.min(0.42, (driftX / Math.max(1, width)) * 0.85))
    const pitch = -0.22 + Math.sin(elapsed * 0.28 + 0.5) * 0.06 - Math.max(-0.22, Math.min(0.22, (driftY / Math.max(1, height)) * 0.45))
    const roll = pose.heading * 0.8

    const cosYaw = Math.cos(yaw)
    const sinYaw = Math.sin(yaw)
    const cosPitch = Math.cos(pitch)
    const sinPitch = Math.sin(pitch)
    const cosRoll = Math.cos(roll)
    const sinRoll = Math.sin(roll)

    const focal = 760 * scale
    const minDepthDenom = 200 * scale
    const zSpan = Math.max(1, 380 * scale)
    const reveal = easeOut((elapsed + 0.18) / 1.15)
    const bodyPhase = pose.tailPhase * 0.48
    const finWaveAmp = Math.sin(pose.finPhase) * 10 * scale
    const finZAmp = Math.cos(pose.finPhase) * 18 * scale
    const wavePhase = elapsed * 0.85
    const pulsePhase = elapsed * 1.15
    const revealAngleBase = elapsed * 0.56
    const tailZPhase = pose.tailPhase * 0.9

    const project3D = (lx, ly, lz, nx = 0, ny = 0, nz = 1, out = projected) => {
      const x1 = lx * cosYaw + lz * sinYaw
      const z1 = -lx * sinYaw + lz * cosYaw
      const y2 = ly * cosPitch - z1 * sinPitch
      const rz = ly * sinPitch + z1 * cosPitch
      const rx = x1 * cosRoll - y2 * sinRoll
      const ry = x1 * sinRoll + y2 * cosRoll

      const persp = focal / Math.max(minDepthDenom, focal - rz)

      const nx1 = nx * cosYaw + nz * sinYaw
      const nz1 = -nx * sinYaw + nz * cosYaw
      const ny2 = ny * cosPitch - nz1 * sinPitch
      const rnz = ny * sinPitch + nz1 * cosPitch
      const rnx = nx1 * cosRoll - ny2 * sinRoll
      const rny = nx1 * sinRoll + ny2 * cosRoll

      out.sx = centerX + rx * persp
      out.sy = centerY + ry * persp
      out.rz = rz
      out.persp = persp
      out.rnx = rnx
      out.rny = rny
      out.rnz = rnz
      return out
    }

    // Project the shadow onto the plane below the whale.
    const floorY = 295 * scale
    const floorShadowProj = project3D(0, floorY, 0, 0, -1, 0)
    context.save()
    context.globalCompositeOperation = 'source-over'
    const shadowRx = 220 * scale * floorShadowProj.persp
    const shadowRy = shadowRx * Math.max(0.22, Math.abs(Math.sin(pitch)) * 0.95)
    const pool = context.createRadialGradient(
      floorShadowProj.sx, floorShadowProj.sy, 0,
      floorShadowProj.sx, floorShadowProj.sy, shadowRx,
    )
    if (light) {
      pool.addColorStop(0, `rgba(37, 99, 235, ${0.09 * reveal})`)
      pool.addColorStop(1, 'rgba(37, 99, 235, 0)')
    } else {
      pool.addColorStop(0, `rgba(56, 168, 245, ${0.12 * reveal})`)
      pool.addColorStop(1, 'rgba(56, 168, 245, 0)')
    }
    context.save()
    context.translate(floorShadowProj.sx, floorShadowProj.sy)
    context.scale(1, shadowRy / Math.max(1, shadowRx))
    context.fillStyle = pool
    context.beginPath()
    context.arc(0, 0, shadowRx, 0, Math.PI * 2)
    context.fill()
    context.restore()

    const floorRingRadii = [145, 228, 315]
    for (let ri = 0; ri < floorRingRadii.length; ri += 1) {
      const pulseR = Math.sin(elapsed * 0.9 - ri * 1.1) * 8
      const rWorld = (floorRingRadii[ri] + pulseR) * scale
      context.strokeStyle = light
        ? `rgba(59, 130, 246, ${(0.09 - ri * 0.02) * reveal})`
        : `rgba(118, 208, 248, ${(0.11 - ri * 0.025) * reveal})`
      context.lineWidth = 0.75
      context.beginPath()
      for (let step = 0; step <= 64; step += 1) {
        const a = (step / 64) * Math.PI * 2
        const pt = project3D(Math.cos(a) * rWorld, floorY, Math.sin(a) * rWorld)
        if (step === 0) context.moveTo(pt.sx, pt.sy)
        else context.lineTo(pt.sx, pt.sy)
      }
      context.stroke()
    }

    context.globalCompositeOperation = light ? 'source-over' : 'lighter'
    context.fillStyle = light ? 'rgb(59, 130, 246)' : 'rgb(112, 204, 248)'
    for (let fi = 0; fi < floorParticles.length; fi += 1) {
      const fp = floorParticles[fi]
      const rFrac = ((fp.radius + (elapsed * 18 * fp.speed)) % 330)
      const rWorld = rFrac * scale
      const a = fp.angle + (elapsed * 0.05)
      const pt = project3D(Math.cos(a) * rWorld, floorY, Math.sin(a) * rWorld)
      const edgeFade = Math.sin((rFrac / 330) * Math.PI)
      context.globalAlpha = fp.alpha * edgeFade * reveal * (light ? 0.75 : 0.9)
      const rDot = Math.max(0.4, fp.size * scale * pt.persp)
      context.beginPath()
      context.arc(pt.sx, pt.sy, rDot, 0, Math.PI * 2)
      context.fill()
    }
    context.globalAlpha = 1
    context.restore()

    // Store both halves of the orbit before drawing the whale.
    const orbitRx = 355 * scale
    const orbitRz = 325 * scale
    for (let step = 0; step <= 96; step += 1) {
      const a = (step / 96) * Math.PI * 2
      const o3 = orbitLocal3D(a, orbitRx, orbitRz, 0)
      project3D(o3.x, o3.y, o3.z, 0, 0, 1, orbitArcPoints[step])
    }

    const strokeOrbitHalf = (isFrontHalf) => {
      context.globalCompositeOperation = light ? 'source-over' : 'lighter'
      context.strokeStyle = light
        ? `rgba(59, 130, 246, ${(isFrontHalf ? 0.18 : 0.075) * reveal})`
        : `rgba(128, 218, 252, ${(isFrontHalf ? 0.22 : 0.085) * reveal})`
      context.lineWidth = isFrontHalf ? 0.9 : 0.6
      context.beginPath()
      let penDown = false
      for (let step = 0; step <= 96; step += 1) {
        const pt = orbitArcPoints[step]
        const matches = isFrontHalf ? pt.rz >= 0 : pt.rz < 0
        if (!matches) {
          penDown = false
          continue
        }
        if (!penDown) {
          context.moveTo(pt.sx, pt.sy)
          penDown = true
        } else {
          context.lineTo(pt.sx, pt.sy)
        }
      }
      context.stroke()
    }

    strokeOrbitHalf(false)

    // Project the whale and its orbit together.
    sparkGlows.length = 0
    for (let index = 0; index < particles.length; index += 1) {
      const particle = particles[index]
      const localReveal = reveal === 1 ? 1 : easeOut((reveal - particle.delay * 0.25) / 0.82)
      if (localReveal <= 0) continue

      let proj
      if (particle.isOrbit) {
        const angle = particle.angle + (elapsed * particle.speed)
        const o3 = orbitLocal3D(
          angle,
          (355 + particle.radiusOffset) * scale,
          (325 + particle.radiusOffset) * scale,
          particle.yJitter * scale,
        )
        proj = project3D(o3.x, o3.y, o3.z, 0, -0.4, 0.92)
      } else {
        const wave = Math.sin(wavePhase + particle.phase + particle.x * 0.012) * 1.1
        const lx = (particle.x - MASK_WIDTH / 2) * scale
        const bodyWave = Math.sin(bodyPhase + particle.x * 0.014) * 2.2 * scale * (0.18 + particle.tailWeight * 0.82)
        const tailWave = Math.sin(pose.tailPhase + particle.x * 0.018) * 12 * scale * particle.tailWeight
        const finWave = finWaveAmp * particle.finWeight
        const ly = (particle.y - MASK_HEIGHT / 2) * scale * pose.breathe + bodyWave + tailWave + finWave + wave
        const zWave = Math.sin(tailZPhase + particle.x * 0.012) * (10 + 36 * particle.tailWeight) * scale
        const finZ = finZAmp * particle.finWeight
        const lz = particle.z * scale * pose.breathe + zWave + finZ
        proj = project3D(lx, ly, lz, particle.nx, particle.ny, particle.nz)
      }

      let x = proj.sx
      let y = proj.sy
      if (localReveal < 1) {
        const dispersion = (1 - localReveal) ** 2 * scale * proj.persp
        const spiral = (18 + particle.delay * 38) * dispersion
        const angle = particle.phase + revealAngleBase
        x += Math.cos(angle) * spiral + 14 * dispersion
        y += Math.sin(angle) * spiral
      }

      const depthNorm = Math.max(0, Math.min(1, (proj.rz / zSpan + 1) * 0.5))
      let excitement = 0
      let pushX = 0
      let pushY = 0
      const reactStrength = 0.35 + 0.65 * depthNorm
      if (pointer.active) {
        const dx = x - pointer.x
        const dy = y - pointer.y
        const distSq = dx * dx + dy * dy
        if (distSq > 0.01 && distSq < 25600) {
          const dist = Math.sqrt(distSq)
          const fall = 1 - dist / 160
          const force = fall * fall * 40 * reactStrength
          const swirl = fall * 18 * reactStrength
          const wake = fall * 0.5 * reactStrength
          pushX += (dx / dist) * force - (dy / dist) * swirl + pointer.vx * wake
          pushY += (dy / dist) * force + (dx / dist) * swirl + pointer.vy * wake
          excitement = fall * reactStrength
        }
      }
      for (const ripple of ripples) {
        const age = elapsed - ripple.at
        const ring = age * 320
        const dx = x - ripple.x
        const dy = y - ripple.y
        const distSq = dx * dx + dy * dy
        const outer = ring + 80
        if (distSq > outer * outer) continue
        const dist = Math.sqrt(distSq) || 1
        const band = Math.abs(dist - ring)
        if (band < 80) {
          const force = (1 - band / 80) * Math.max(0, 1 - age / 1.1) * 36 * reactStrength
          pushX += (dx / dist) * force
          pushY += (dy / dist) * force
        }
      }
      particle.ox += (pushX - particle.ox) * 0.18
      particle.oy += (pushY - particle.oy) * 0.18
      x += particle.ox
      y += particle.oy

      const slice = Math.min(DEPTH_SLICES - 1, Math.max(0, Math.floor(depthNorm * DEPTH_SLICES)))
      const isFrontSlice = slice >= 3
      const pulse = 0.86 + Math.sin(pulsePhase + particle.phase) * 0.14
      const drawRadius = Math.max(0.48, particle.size * scale * 1.08 * pulse * proj.persp * (0.82 + 0.46 * depthNorm))

      particle.drawX = x
      particle.drawY = y
      particle.drawRadius = drawRadius

      let colorKey
      let alpha
      if (particle.isOrbit) {
        colorKey = particle.spark ? 6 : (isFrontSlice ? 5 : 2)
        const orbitDepth = isFrontSlice ? (0.82 + 0.35 * depthNorm) : (0.30 + 0.32 * depthNorm)
        alpha = Math.min(light ? 0.86 : 0.94, particle.baseAlpha * localReveal * orbitDepth * (1 + excitement * 0.5))
        if (!light && isFrontSlice && particle.spark && localReveal > 0.82) {
          sparkGlows.push(x, y, drawRadius * 3.0)
        }
      } else {
        const diff1 = Math.max(0, proj.rnx * L1X + proj.rny * L1Y + proj.rnz * L1Z)
        const diff2 = Math.max(0, proj.rnx * L2X + proj.rny * L2Y + proj.rnz * L2Z) * 0.68
        const diffuse = Math.min(1, diff1 + diff2)
        const rim = (1 - Math.min(1, Math.abs(proj.rnz))) ** 2.0
        const shade = Math.max(0, Math.min(1, (0.20 + diffuse * 0.60 + rim * 0.42 + (particle.isContour ? 0.15 : 0)) * (0.44 + 0.56 * depthNorm)))

        colorKey = particle.spark
          ? (isFrontSlice ? 6 : 4)
          : Math.min(6, Math.floor(shade * 6.99))

        if (light) {
          const sliceBoost = LIGHT_DEPTH[slice]
          const raw = particle.baseAlpha * localReveal * (particle.spark ? 1.25 : 1) * (0.62 + 0.50 * shade) * sliceBoost * (1 + excitement * 0.42)
          alpha = isFrontSlice ? Math.min(0.96, Math.max(0.42, raw)) : Math.min(0.46, Math.max(0.16, raw))
        } else {
          const sliceBoost = DARK_DEPTH[slice]
          alpha = Math.min(1, particle.baseAlpha * localReveal * (particle.spark ? 1.5 : 1) * (0.48 + 0.56 * shade) * sliceBoost * (1 + excitement * 0.62))
        }

        if (!light && slice >= 4 && particle.spark && localReveal > 0.85 && (diffuse > 0.42 || rim > 0.45)) {
          sparkGlows.push(x, y, drawRadius * 3.1)
        }
      }

      const alphaKey = Math.min(ALPHA_LEVELS - 1, Math.max(0, (alpha * ALPHA_LEVELS) | 0))
      sliceBuckets[slice][colorKey * ALPHA_LEVELS + alphaKey].push(index)
    }

    // Blend the six depth slices from back to front.
    for (let slice = 0; slice < DEPTH_SLICES; slice += 1) {
      if (light) {
        drawBuckets(sliceBuckets[slice], slice < 3 ? LIGHT_BACK_PALETTE : LIGHT_FRONT_PALETTE, 'source-over')
      } else {
        drawBuckets(sliceBuckets[slice], DARK_PALETTE, slice < 3 ? 'source-over' : 'lighter')
      }
    }

    strokeOrbitHalf(true)

    if (!light && sparkGlows.length > 0) {
      context.globalCompositeOperation = 'lighter'
      context.fillStyle = 'rgba(182, 240, 255, 0.11)'
      context.beginPath()
      for (let i = 0; i < sparkGlows.length; i += 3) {
        const gx = sparkGlows[i]
        const gy = sparkGlows[i + 1]
        const gr = sparkGlows[i + 2]
        context.moveTo(gx + gr, gy)
        context.arc(gx, gy, gr, 0, Math.PI * 2)
      }
      context.fill()
    }

    context.globalCompositeOperation = light ? 'source-over' : 'lighter'
    for (const ripple of ripples) {
      const age = elapsed - ripple.at
      const fade = Math.max(0, 1 - age / 1.1)
      context.strokeStyle = light
        ? `rgba(59, 130, 246, ${0.24 * fade})`
        : `rgba(147, 224, 248, ${0.22 * fade})`
      context.lineWidth = 1
      context.beginPath()
      context.arc(ripple.x, ripple.y, Math.max(1, age * 320), 0, Math.PI * 2)
      context.stroke()
    }

    // Anchor the eye and bubbles to the curved surface.
    const eyeZ = sampleZ(388, 354) * 0.96
    const eyeLx = (388 - MASK_WIDTH / 2) * scale
    const eyeLy = (354 - MASK_HEIGHT / 2) * scale * pose.breathe
    const eyeLz = eyeZ * scale * pose.breathe
    const eyeProj = project3D(eyeLx, eyeLy, eyeLz, 0.08, -0.06, 0.99)
    if (eyeProj.rnz > 0.05) {
      context.shadowColor = light ? 'rgba(37, 99, 235, 0.5)' : 'rgba(188, 244, 255, 0.95)'
      context.shadowBlur = light ? 8 : 14
      context.fillStyle = light
        ? `rgba(29, 78, 216, ${0.9 * reveal})`
        : `rgba(232, 252, 255, ${0.88 * reveal})`
      context.beginPath()
      context.arc(eyeProj.sx, eyeProj.sy, Math.max(1.2, 2.0 * scale * eyeProj.persp), 0, Math.PI * 2)
      context.fill()
      context.shadowBlur = 0
    }

    const blowZ = sampleZ(245, 104) * 0.65
    const blowLx = (245 - MASK_WIDTH / 2) * scale
    const blowLy = (104 - MASK_HEIGHT / 2) * scale * pose.breathe
    const blowLz = blowZ * scale * pose.breathe
    const blowProj = project3D(blowLx, blowLy, blowLz, 0, -1, 0)
    for (const bubble of breathBubbles) {
      const bubbleProgress = (elapsed * 0.17 + bubble.delay) % 1
      const bubbleAlpha = Math.sin(bubbleProgress * Math.PI) * 0.24 * reveal
      const bubbleX = blowProj.sx + Math.sin(bubble.phase + bubbleProgress * 5) * 8 * bubble.drift * scale - bubbleProgress * 13 * scale
      const bubbleY = blowProj.sy - bubbleProgress * 92 * scale * blowProj.persp
      context.strokeStyle = light
        ? `rgba(59, 130, 246, ${bubbleAlpha * 1.35})`
        : `rgba(147, 224, 248, ${bubbleAlpha})`
      context.lineWidth = Math.max(0.45, 0.7 * scale * blowProj.persp)
      context.beginPath()
      context.arc(bubbleX, bubbleY, Math.max(0.6, bubble.size * scale * blowProj.persp), 0, Math.PI * 2)
      context.stroke()
    }

    return surface.transferToImageBitmap()
  }
}

const draw = createScene()
self.onmessage = ({ data }) => {
  const bitmap = draw(data)
  self.postMessage(bitmap, [bitmap])
}
