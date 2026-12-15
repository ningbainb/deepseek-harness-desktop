import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'

// The field guide and the flying bugs share one set of hand-drawn wing markings.
// Each design describes a right wing on a 64 x 112 sheet, hinged at (0, 56).
const navy = '#102650'
const pearl = '#fffcdf'
const palette = [
  // outline, body, highlight, half span, wing pitch, opening, amplitude, frequency
  [navy, '#218fe0', '#61f9ff', .56, -.65, .28, .70, 11.5],
  ['#4b2833', '#ffb21d', '#ffed70', .49, -.89, .04, .74, 32],
  ['#241b39', '#fa3f4f', '#ffac87', .46, -.71, .17, .53, 21],
  ['#422568', '#b47fff', '#ffe888', .55, -.62, .20, .65, 9.5],
  ['#093e50', '#00b88d', '#9bffcf', .60, -1.04, .03, .40, 30],
  ['#8d390e', '#ffb208', '#fffca5', .59, -.60, .24, .71, 8.5]
]

function spot(x, y, r) {
  return `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2*r} 0`
}

function star(x, y, r) {
  const h = r * .27
  return `M${x} ${y-r}l${h} ${r-h} ${r-h} ${h} ${h-r} ${h} ${-h} ${r-h} ${-h} ${h-r} ${h-r} ${-h} ${r-h} ${-h}Z`
}

function design(i) {
  const [ink, body, light] = palette[i]
  const paths = []
  const fill = (color, d) => paths.push([d, color])
  const line = (color, w, d) => paths.push([d, color, w])
  const dots = (color, ...points) => fill(color, points.map(p => spot(...p)).join(''))
  switch (i) {
    case 0: // 记忆蝶
      fill(ink, 'M0 52C32 38 58 51 51 70Q50 78 44 79Q41 87 33 86Q23 95 13 84Q3 74 0 52Z')
      fill('#2660db', 'M3 55Q37 44 45 62C50 72 30 85 18 80Q6 74 3 55Z')
      fill('#01b8f7', 'M5 55Q20 75 23 76Q34 78 39 68Q40 58 5 55Z')
      fill(light, 'M6 55Q33 56 33 65Q25 72 6 55Z')
      dots(pearl,[17,84,1.9],[27,85,2.1],[38,80,2.1],[46,72,1.7])
      fill(ink, 'M0 56C10 24 48 3 58 10Q67 15 59 32C61 40 57 46 52 48Q51 57 40 58L4 61Z')
      fill(body, 'M3 55Q17 27 46 19Q58 16 50 36L42 51Q27 58 3 55Z')
      fill('#04deff', 'M5 53Q19 25 46 23Q47 45 5 53Z')
      fill(light, 'M7 51C17 35 35 26 43 27Q25 41 7 51Z')
      line(ink, 1.6, 'M4 56Q22 51 47 23M19 49Q38 46 49 36M18 50L41 53M19 46L31 29M8 58L22 79')
      dots('#fff',[55,16,3],[55,27,2.3],[54,37,2.5],[48,45,2.1],[43,52,1.8])
      dots(light,[46,15,1.4],[36,20,1.7],[27,25,1.4],[35,71,2.7])
      break
    case 1: // 队列蜂
      fill('#3e708a', 'M4 50Q45 33 53 60Q55 77 36 76Q17 74 4 50Z')
      fill('#8bdffe', 'M7 52Q42 38 50 60Q52 71 38 72Q19 71 7 52Z')
      fill('#fff', 'M16 56Q37 48 46 63Q39 69 16 56Z')
      fill('#3c6475', 'M1 57C2 33 32 -3 52 12Q75 29 45 50Q34 57 1 57Z')
      fill('#8bdffe', 'M5 54C13 22 41 6 52 17Q69 33 39 49Q28 54 5 54Z')
      fill('#c8f9ff', 'M7 53C18 28 46 6 54 24Q61 35 38 44Z')
      line('#71c6e5', 1.8, 'M12 52Q36 38 45 21M31 37Q39 34 52 35')
      line('#fff', 4, 'M30 22Q42 13 49 20')
      dots('#fff',[54,26,2],[24,27,2.2],[38,66,2])
      break
    case 2: // 断点瓢虫
      fill('#40395f', 'M3 54Q37 32 58 52Q67 76 37 78Q14 74 3 54Z')
      fill('#fcb2c5', 'M10 55Q34 39 54 53Q63 69 40 74Z')
      fill('#fff6d7', 'M13 55Q41 44 52 57Q58 72 38 68Z')
      fill(ink, 'M2 58C3 18 30 4 51 24Q67 41 54 57Q42 69 2 58Z')
      fill('#b51140', 'M6 55C8 21 29 11 48 26Q71 58 33 59Z')
      fill(body, 'M7 53C9 23 30 12 48 27C68 53 27 57 7 53Z')
      fill('#ff7460', 'M9 44Q14 14 40 23Q30 37 9 44Z')
      dots(ink,[24,33,6.3],[44,42,7.4],[21,50,4.3])
      line('#ffdfca', 3.6, 'M26 24Q32 21 38 24')
      dots('#fff',[41,26,1.6],[46,39,1.8])
      break
    case 3: // 幻影蛾
      fill(ink, 'M1 53Q28 39 47 65Q47 73 40 79C31 90 48 101 32 109Q35 94 22 89Q6 84 1 53Z')
      fill('#7840e9', 'M4 56Q29 49 44 65Q44 72 37 79Q32 83 36 100Q31 89 24 86Q7 78 4 56Z')
      fill(body, 'M5 56Q31 50 40 66Q25 69 26 84Q11 77 5 56Z')
      fill('#ffe2fb', 'M8 55Q21 55 32 63Q17 65 18 72Z')
      fill(ink, 'M0 57Q8 17 25 12Q44 7 62 38Q63 47 52 48Q47 59 39 57Q29 65 1 57Z')
      fill('#7543d0','M3 54Q12 13 29 15Q44 16 58 38Q55 43 48 44Q45 54 38 53Q28 60 3 54Z')
      fill(body, 'M3 53Q18 6 38 20Q50 28 51 39Q28 37 26 53Z')
      fill('#dfb8ff','M5 53Q22 10 36 21Q17 30 20 45Z')
      fill(light, 'M37 22C23 18 18 37 30 42Q40 46 46 36C34 42 28 27 37 22Z')
      fill(pearl, star(41,30,5)+star(30,73,8)+star(19,49,4))
      dots('#fff',[51,40,1.7],[42,49,2],[34,52,1.7],[24,43,1.5],[35,81,1.6])
      break
    case 4: // 回环蜻蜓
      fill(ink, 'M1 52C14 47 54 57 58 72Q60 84 46 83Q30 80 1 56Z')
      fill('#26cfa9', 'M6 54Q43 55 55 72Q56 83 43 79Z')
      fill(light, 'M9 55Q44 57 50 70L42 76Z')
      fill(ink, 'M0 54C13 34 49 18 60 33Q69 46 47 50L2 57Z')
      fill(body, 'M5 54C18 36 51 22 58 35Q64 48 38 48Z')
      fill(light, 'M7 53Q28 32 48 33L50 43Z')
      fill('#fff', 'M8 53Q24 39 43 36L42 40ZM10 56Q36 59 44 69Z')
      line('#129f96', 1.4, 'M30 48L34 37M40 47L45 32M25 59L32 70M37 63L44 75')
      dots('#fff',[54,37,2.7],[49,74,2.5])
      break
    case 5: // 星光蝶
      fill(ink, 'M2 54Q24 42 54 63Q44 73 39 72L49 98Q34 91 28 80Q21 92 13 77Z')
      fill('#ff7026', 'M5 54L48 63L35 69L43 91L26 74Q21 85 16 76Z')
      fill(body, 'M6 55L41 64L29 67L34 79L24 71L20 78Z')
      fill('#fff27a', 'M9 57L28 64L22 72Z')
      fill(ink, 'M1 53Q12 12 61 4L56 24L62 34L54 37L58 48L48 49L48 60L8 59Z')
      fill('#ff8022', 'M4 53Q17 18 57 9L51 25L57 32L49 36L53 45L44 46L44 56L7 56Z')
      fill(body, 'M4 54Q17 19 53 13L45 29L51 32L39 36L45 43L36 45L37 53Z')
      fill('#ffed53', 'M5 54Q23 21 48 17L39 32L30 36L34 40L20 42L30 49Z')
      fill('#fffca5', 'M6 53Q21 30 44 20L23 40Z')
      line(ink, 1.5, 'M8 57L25 42L31 23M12 56L49 35M20 51L44 47M14 62L30 75')
      fill('#ff7420', star(37,34,16))
      fill('#fff', star(37,34,12)+star(23,67,7)+star(49,18,4))
      dots('#fff9af',[40,51,2],[51,41,1.9],[44,65,2],[37,83,1.7])
  }
  return paths
}

export function insectArt(i) {
  const [ink, main, light] = palette[i]
  const wing = design(i).map(([d, color, w]) =>
    `<path d="${d}" ${w ? `fill="none" stroke="${color}" stroke-width="${w}"` : `fill="${color}"`}/>`
  ).join('')
  const circle = (x,y,r,color) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${color}"/>`
  const stalk = i === 4 ? '' : `<path d="M0 44Q7 22 17 23" fill="none" stroke="${ink}" stroke-width="3"/>${circle(17,23,3.8,ink)}${circle(17,22,2,light)}`
  let body
  if (i === 4) {
    body = `<path d="M0 48L0 105" stroke="${ink}" stroke-width="9"/><path d="M0 50L0 104" stroke="${main}" stroke-width="5" stroke-dasharray="5 4"/>`
  } else if (i === 1) {
    body = `<path fill="${ink}" d="M-6 82L0 98L6 82Z"/><ellipse cy="65" rx="21" ry="26" fill="${ink}"/><ellipse cy="65" rx="18" ry="23" fill="${main}"/><path d="M-19 61Q0 69 19 61M-15 76Q0 83 15 76" fill="none" stroke="${ink}" stroke-width="7"/>`
  } else if (i === 2) {
    body = `<ellipse cy="66" rx="22" ry="24" fill="${ink}"/><ellipse cy="67" rx="19" ry="20" fill="${main}"/><path d="M0 61V87" stroke="${ink}" stroke-width="3"/>${circle(-10,73,5,ink)}${circle(10,73,5,ink)}`
  } else {
    body = `<ellipse cy="66" rx="10.5" ry="24" fill="${ink}"/><ellipse cy="65" rx="7" ry="20" fill="${main}"/><path d="M-7 68Q0 72 7 68M-6 77Q0 81 6 77" stroke="${ink}" stroke-width="3" fill="none"/>`
  }
  const mirror = s => `<g>${s}</g><g transform="scale(-1 1)">${s}</g>`
  const face = i === 3 ? '#fff5c5' : i === 2 ? '#524164' : main
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="100%" height="100%" style="display:block" aria-hidden="true" stroke="none" stroke-linejoin="round" stroke-linecap="round">
    <g transform="translate(64 8)">
      ${mirror(wing)}${body}${mirror(stalk)}
      ${i===3 ? circle(0,58,15,ink)+circle(0,58,12,'#fff1be') : ''}
      <ellipse cy="45" rx="17.5" ry="16" fill="${ink}"/>
      <ellipse cy="45" rx="14.5" ry="13.1" fill="${face}"/>
      <ellipse cy="49" rx="13" ry="9.1" fill="${pearl}"/>
      ${mirror(circle(6,46,3.8,'#172139') + circle(5,44.6,1.55,'#fff') + circle(10,51,1.8,'#fe8c8b'))}
      <path d="M-2 51Q0 54 2 51" stroke="${ink}" fill="none" stroke-width="1.7"/>
      ${i===5 ? `<path fill="#fff" d="${star(0,36,6)}"/>` : ''}
    </g></svg>`
}

// Static details are baked into a single vertex-coloured mesh per species.
const bodyMaterial = new THREE.MeshLambertMaterial({ vertexColors: true })
const models = new Map()
const up = new THREE.Vector3(0, 1, 0)

function makeBody(i) {
  const [ink, main, light] = palette[i]
  const parts = []
  function paint(geo, color) {
    const rgb = new THREE.Color(color)
    const colors = new THREE.BufferAttribute(new Float32Array(3 * geo.attributes.position.count), 3)
    for (let n = 0; n < colors.count; n++) colors.setXYZ(n, rgb.r, rgb.g, rgb.b)
    geo.setAttribute('color', colors)
    geo.deleteAttribute('uv')
    parts.push(geo)
  }
  function oval(color, x, y, z, w, h, d, segments=8, rings=5) {
    const sphere = new THREE.SphereGeometry(1, segments, rings)
    paint(sphere.scale(w,h,d).translate(x,y,z), color)
  }
  function stem(color, a, b, r, tip=r) {
    const start = new THREE.Vector3(...a)
    const end = new THREE.Vector3(...b)
    const center = start.clone().lerp(end, .5)
    const geo = new THREE.CylinderGeometry(tip, r, start.distanceTo(end), 6, 1, true)
    geo.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up,end.sub(start).normalize()))
    paint(geo.translate(center.x, center.y, center.z), color)
  }
  // Spherical bands meet precisely at the latitude seams, with no overdraw.
  function bands(w,h,d,y,z,colors) {
    const step = Math.PI / colors.length
    colors.forEach((color, n) => {
      const geo = new THREE.SphereGeometry(1,14,2,0,2*Math.PI,n*step,step)
      geo.rotateX(Math.PI/2).scale(w,h,d).rotateX(-.26)
      paint(geo.translate(0,y,z), color)
    })
  }

  if (i === 1) {
    bands(.172,.158,.232,-.021,-.057,[main,ink,main,ink,main,ink,main])
    stem(ink,[0,-.068,-.258],[0,-.096,-.354],.042,.002)
  } else if (i === 2) {
    oval(ink,0,-.042,-.029,.197,.135,.216,14,8)
    oval(main,0,.008,-.044,.19,.161,.21,16,9)
    oval(ink,0,.012,-.046,.012,.16,.211,10,8)
    for (const side of [-1,1]) {
      oval(ink,.089*side,.135,-.083,.037,.019,.04)
      oval(ink,.082*side,.042,-.222,.033,.04,.019)
      oval('#ffb3a4',.11*side,.112,.002,.026,.016,.031)
    }
  } else if (i === 4) {
    for (let n=0; n<7; n++) {
      const radius = .04 - .0028*n
      const z = -.051 - n*.063
      stem(main,[0,z*.20,z],[0,(z-.048)*.20,z-.048],radius,radius*.85)
      stem(ink,[0,(z-.048)*.20,z-.048],[0,(z-.063)*.20,z-.063],radius*.85,radius-.0028)
    }
    oval(light,0,-.098,-.49,.026,.026,.039)
    oval(ink,0,-.091,-.454,.027,.027,.019,7,5)
    oval(main,0,.016,.015,.089,.09,.131,12,7)
  } else {
    bands(.073,.075,.175,-.049,-.097,[ink,main,ink,main,ink,light,ink])
    oval(i===3 ? pearl : main,0,.002,.021,.11,.111,.132,12,7)
    if (i === 3) {
      for (let n=0; n<8; n++) {
        const a = n*Math.PI/4
        oval(pearl,.1*Math.cos(a),.015+.1*Math.sin(a),.064,.04,.04,.048,6,4)
      }
    }
  }

  const fat = i === 1 || i === 2
  const legY = fat ? -.075 : -.035
  const legX = fat ? .128 : .066
  for (const side of [-1,1]) {
    for (let n=-1; n<=1; n++) {
      const foot = [side*(legX+.052-.016*Math.abs(n)),legY-.093,.033+n*.096]
      stem(ink,[side*legX,legY,n*.073],foot,.014,.009)
      oval(ink,...foot,.016,.016,.025,5,3)
    }
  }
  // Drop the abdomen below the face so stripes read at a shallow game camera angle.
  const tilt = fat ? -.75 : -.62
  for (const part of parts) part.rotateX(tilt)
  const headY = fat ? .035 : .072
  const headZ = fat ? .156 : .133
  const size = fat ? .144 : .128
  const face = i === 3 ? '#ffedb2' : i === 2 ? '#3d304f' : main
  oval(face,0,headY,headZ,size,size*.95,size*.89,14,9)
  oval(pearl,0,headY-.019,headZ+size*.52,size*.89,size*.66,size*.48,12,7)
  if (i===5) {
    oval('#fffdd4',0,headY+.073,headZ+.088,.012,.033,.016)
    oval('#fffdd4',0,headY+.073,headZ+.088,.033,.011,.016)
  }
  for (const side of [-1,1]) {
    const eye = size*.426*side
    const eyeSize = i===4 ? .045 : .031
    oval('#121c38',eye,headY,headZ+size*.927,eyeSize,eyeSize*1.19,.023,10,6)
    oval('#ffffff',eye-.006,headY+.013,headZ+size*.927+.018,.011,.012,.007,6,4)
    oval('#ff8589',size*.65*side,headY-.041,headZ+size*.84,.021,.013,.013,6,4)
    stem(ink,[0,headY-.035,headZ+size*.997],[side*.017,headY-.027,headZ+size*.997],.005)
    if (i !== 4) {
      const a = [side*.051,headY+.077,headZ+.015]
      const b = [side*.084,headY+.164,headZ+.041]
      const c = [side*.132,headY+.19,headZ+.049]
      stem(ink,a,b,.009,.007)
      stem(ink,b,c,.007)
      oval(ink,...c,.022,.023,.023,7,5)
      oval(light,c[0]-.003,c[1]+.008,c[2]+.014,.013,.012,.011,6,4)
      if (i===3) {
        stem(light,b,[side*.073,headY+.203,headZ+.042],.008,.001)
        stem(light,b,[side*.134,headY+.145,headZ+.042],.008,.001)
      }
    }
  }
  return mergeGeometries(parts, false)
}

function makeModel(i) {
  // A cutout texture on a bowed wing keeps every vein crisp in one draw call.
  const canvas = document.createElement('canvas')
  canvas.width = 256
  canvas.height = 448
  const g = canvas.getContext('2d')
  g.scale(4,4)
  g.lineJoin='round'
  g.lineCap='round'
  for (const [d,color,w] of design(i)) {
    const path = new Path2D(d)
    if (w) {
      g.strokeStyle=color
      g.lineWidth=w
      g.stroke(path)
    } else {
      g.fillStyle=color
      g.fill(path)
    }
  }
  const map = new THREE.CanvasTexture(canvas)
  map.colorSpace = THREE.SRGBColorSpace
  const wingMaterial = new THREE.MeshBasicMaterial({
    map, alphaTest:.36, side:THREE.DoubleSide, toneMapped:false
  })
  const span = palette[i][3]
  const wing = new THREE.PlaneGeometry(span, span*112/64, 6, 7)
  const p = wing.attributes.position
  for (let n=0; n<p.count; n++) {
    const t = wing.attributes.uv.getX(n)
    p.setXYZ(n, span*t, p.getY(n), -.094*t*t + .16*t*p.getY(n))
  }
  return { body:makeBody(i), wing, wingMaterial }
}

export function createInsect(i) {
  if (!models.has(i)) models.set(i,makeModel(i))
  const { body, wing, wingMaterial } = models.get(i)
  const [, , , , pitch, opening, amplitude, frequency] = palette[i]
  const root = new THREE.Group()
  const hinge = new THREE.Group()
  const left = new THREE.Mesh(wing,wingMaterial)
  const right = new THREE.Mesh(wing,wingMaterial)
  left.scale.x=-1
  left.position.x=-.024
  right.position.x=.024
  hinge.position.set(0, i===4 ? .085 : .03, -.055)
  hinge.rotation.x=pitch
  hinge.add(left,right)
  root.add(new THREE.Mesh(body,bodyMaterial),hinge)
  function update(time) {
    const phase = time*frequency
    const angle = opening + amplitude*Math.sin(phase+.11*Math.sin(phase))
    right.rotation.y=angle
    left.rotation.y=-angle
    hinge.rotation.x=pitch+.067*Math.cos(phase)
  }
  update(0)
  return { root, update }
}
