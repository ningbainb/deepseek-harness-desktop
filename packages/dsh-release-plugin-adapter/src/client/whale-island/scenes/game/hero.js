import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import {requestModel} from '../bridge.js'
import {outfits} from './records.js'

const clips = { idle: 'Idle', walk: 'Walk', run: 'Run', jump: 'Jump', catch: 'Bow', cheer: 'Cheer' }
const clamp = THREE.MathUtils.clamp
const ease = THREE.MathUtils.smoothstep
const Vec = THREE.Vector3

// Adapted from the matching Dafeiyu Studio preview. Keep the painted highlights
// readable at gameplay size, even when the camera is looking down from above.
function paintCharacter(model) {
  const body = model.getObjectByName('Body')
  const face = model.getObjectByName('Face')
  const paint = new THREE.ShaderMaterial({
    vertexColors: true,
    vertexShader: `
      #include <common>
      #include <morphtarget_pars_vertex>
      #include <skinning_pars_vertex>
      varying vec3 vn, pigment;
      void main() {
        pigment = color.rgb;
        #include <beginnormal_vertex>
        #include <morphnormal_vertex>
        #include <skinbase_vertex>
        #include <skinnormal_vertex>
        #include <begin_vertex>
        #include <morphtarget_vertex>
        #include <skinning_vertex>
        vn = normalMatrix * objectNormal;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(transformed, 1.);
      }
    `,
    fragmentShader: `
      varying vec3 vn, pigment;
      void main() {
        vec3 n = normalize(vn);
        float key = dot(n, normalize(vec3(-.47,.74,.61)));
        float lit = smoothstep(-.23,.12,key);
        float skin = smoothstep(.015,.15,pigment.r-pigment.b);
        float hair = smoothstep(.06,.24,pigment.b-pigment.r);
        float value = .71 + .14*lit + .055*(1.+n.y) + .17*max(key,0.);
        vec3 shade = mix(vec3(.87,.915,1.04),vec3(1.025,1.01,1.),lit)*value;
        shade = mix(shade, mix(vec3(.93,.83,.87),vec3(1.045,1.015,1.),
          .48*lit+.22*(1.+n.y)+.08*max(key,0.)),skin);
        float edge = pow(1.-clamp(n.z,0.,1.),2.3);
        float rim = edge*smoothstep(-.3,.85,dot(n,normalize(vec3(.75,.8,-.05))));
        float gloss = pow(max(dot(n,normalize(vec3(-.32,.55,1.))),0.),24.);
        vec3 sheen = vec3(.56,.77,1.)*rim*.15 + vec3(.76,.85,1.)*gloss*(.02+.074*hair);
        gl_FragColor = vec4(pigment*shade + smoothstep(.025,.15,pigment.b)*sheen,1.);
        #include <colorspace_fragment>
      }
    `
  })
  for (const material of new Set([body.material, face.material])) material.dispose()
  body.material = face.material = paint
  body.frustumCulled = face.frustumCulled = false
  const outline = body.clone(false)
  outline.name = 'Ink'
  outline.material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    vertexShader: `
      #include <common>
      #include <skinning_pars_vertex>
      void main() {
        #include <beginnormal_vertex>
        #include <skinbase_vertex>
        #include <skinnormal_vertex>
        #include <begin_vertex>
        #include <skinning_vertex>
        vec4 p = modelViewMatrix * vec4(transformed,1.);
        vec3 n = normalize(normalMatrix * objectNormal);
        p.xy += n.xy*.010;
        p.z -= .009;
        gl_Position = projectionMatrix*p;
      }
    `,
    fragmentShader: `
      void main() {
        gl_FragColor = vec4(.009,.018,.075,1.);
        #include <colorspace_fragment>
      }
    `
  })
  model.add(outline)
  return body
}

// The shaft lies along +Y, and the cloth hangs behind the lip along -Z.
// All solid pieces share a draw call. The fabric is a curved, two-sided grid.
function makeNet() {
  const handle = new THREE.Group()
  handle.name = 'ButterflyNet'
  const hoopY = 1.08, radius = .374
  const pieces = []
  function add(g, color) {
    const tint = new THREE.Color(color)
    const count = g.getAttribute('position').count
    const rgb = new THREE.BufferAttribute(new Float32Array(count*3),3)
    for (let i=0; i<count; i++) rgb.setXYZ(i,tint.r,tint.g,tint.b)
    g.setAttribute('color',rgb)
    pieces.push(g)
  }
  function rod(y1, y2, r, color) {
    add(new THREE.CylinderGeometry(r,r,y2-y1,10).translate(0,(y1+y2)/2,0),color)
  }
  rod(-.21,.72,.023,0xe08444)
  rod(-.215,.096,.032,0x385483)
  rod(-.22,-.18,.035,0xffba43)
  rod(.074,.115,.036,0xffc955)
  rod(.595,.724,.047,0xe9553e)
  rod(.594,.63,.049,0xffd267)
  add(new THREE.TorusGeometry(radius,.033,8,40).translate(0,hoopY,0),0xed5037)
  add(new THREE.TorusGeometry(radius-.030,.011,6,40).translate(0,hoopY,0),0xffe6aa)
  for (const sign of [-1,1]) {
    // The folded bow and knot mark the socket of the hoop.
    add(new THREE.SphereGeometry(1,8,6).scale(.085,.045,.034)
      .rotateZ(sign*.41).translate(sign*.085,.67,.03),0x2bd9c2)
    add(new THREE.CylinderGeometry(.024,.045,.168,5).rotateZ(sign*.54)
      .translate(sign*.057,.574,.041),0x1ebfbc)
  }
  add(new THREE.SphereGeometry(.048,10,6).translate(0,.642,.058),0xffc745)
  const solids = new THREE.Mesh(mergeGeometries(pieces),new THREE.MeshLambertMaterial({
    vertexColors: true, emissive: 0x210f09
  }))
  for (const g of pieces) g.dispose()
  handle.add(solids)

  const cloth = new THREE.PlaneGeometry(1,1,32,10)
  const { position, uv } = cloth.attributes
  for (let i=0; i<position.count; i++) {
    const angle = uv.getX(i)*Math.PI*2, t = uv.getY(i)
    const r = (radius-.021)*Math.sqrt(1-t*t)*(1-.30*t)
    position.setXYZ(i, r*Math.cos(angle),hoopY+r*Math.sin(angle)-.185*t*t, -.49*t)
  }
  const gauze = new THREE.ShaderMaterial({
    side: THREE.DoubleSide, transparent: true, depthWrite: false, forceSinglePass: true,
    vertexShader: `
      varying vec2 thread;
      void main() {
        thread = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.);
      }
    `,
    fragmentShader: `
      varying vec2 thread;
      void main() {
        vec2 p = thread.x*16. + thread.y*vec2(4.5,-4.5);
        vec2 nearThread = abs(fract(p+.5)-.5);
        vec2 width = max(fwidth(p),vec2(.01));
        vec2 strand = 1.-smoothstep(.035-.5*width,.035+.5*width,nearThread);
        float yarn = max(strand.x,strand.y);
        yarn = mix(yarn,.17,smoothstep(.65,1.7,max(width.x,width.y)));
        gl_FragColor = vec4(mix(vec3(.53,.94,1.),vec3(1.,.98,.90),yarn),.09+.76*yarn);
        #include <colorspace_fragment>
      }
    `
  })
  handle.add(new THREE.Mesh(cloth,gauze))
  return handle
}

function setupGrip(model, outfit) {
  const upper = model.getObjectByName('UpperArm_L')
  const lower = model.getObjectByName('LowerArm_L')
  const hand = model.getObjectByName('Hand_L')
  const elbow = model.getObjectByName('Elbow_L')
  if (!elbow || elbow.parent !== upper || lower.parent !== upper) throw Error('Incompatible Studio V3 arm')
  const armAxis = lower.position.clone().normalize()
  const forearmAxis = hand.position.clone().normalize()
  const target = new Vec(), aim = new THREE.Quaternion(), orient = new THREE.Euler()
  const net = makeNet()
  // In the studio rig Hand_L is the wrist, slightly above the curled palm.
  if (['raincoat','winter','pajamas'].includes(outfit)) net.position.set(-.050,-.050,.016)
  else net.position.set(-.052,-.064,.044)
  hand.add(net)
  return (action, p, time) => {
    const windup = action==='catch' ? ease(p,0,.16)*(1-ease(p,.16,.36)) : 0
    const swing = action==='catch' ? ease(p,.12,.41)*(1-ease(p,.54,.97)) : 0
    const lift = action==='cheer' || action==='jump' ? Math.sin(Math.PI*p) : 0
    const bob = .03*Math.sin(3*time)
    upper.quaternion.setFromUnitVectors(armAxis,
      target.set(.11-.08*swing,-.145+.17*swing+.075*lift,.091+.12*swing-.07*windup).normalize())
    aim.setFromUnitVectors(forearmAxis,
      target.set(.088-.130*swing+.03*lift,-.034+.083*swing+.092*lift+.13*bob,.21).normalize())
    lower.quaternion.copy(upper.quaternion).invert().multiply(aim)
    // The V3 sibling elbow skin follows half the local forearm bend.
    elbow.quaternion.identity().slerp(lower.quaternion,.5)
    // Counter-rotate the wrist chain, retaining the palm attachment even when
    // the torso bends and the character turns in world space.
    net.quaternion.identity()
    for (let bone=hand; bone!==model; bone=bone.parent) net.quaternion.premultiply(bone.quaternion)
    // Keep the rim outside her silhouette on a low chase camera.
    orient.set(.09-.51*windup+1.65*swing+bob,-.09+.18*windup+.105*swing,
      -.705+.14*windup+.195*swing-.035*lift+bob,'YXZ')
    net.quaternion.invert().multiply(aim.setFromEuler(orient))
  }
}

// Edit each clip once, keeping per-frame work to a single mixer and the grip.
function prepareClip(model, clip) {
  clip.tracks = clip.tracks.filter(t => !/^(UpperArm|LowerArm|Hand|Elbow)_L\./.test(t.name))
  const find = name => clip.tracks.find(t => t.name===name)
  if (clip.name==='Jump') {
    // World gravity owns the vertical arc. Retain bent knees and hair motion.
    const hips = find('Hips.position')
    const rest = model.getObjectByName('Hips').position.y
    for (let i=1; i<hips.values.length; i+=3) hips.values[i] = Math.min(rest,hips.values[i])
  }
  const catchPose = clip.name==='Bow'
  if (catchPose) {
    // Retain the follow-through but keep her eyes open as she tracks the bug.
    const face = find('Face.morphTargetInfluences')
    const { Blink:blink, Talk:talk } = model.getObjectByName('Face').morphTargetDictionary
    for (let i=0; i<face.values.length; i+=face.getValueSize()) {
      face.values[i+talk] = .46*face.values[i+blink]
      face.values[i+blink] = 0
    }
  }
  const tilt = new THREE.Quaternion(), pose = new THREE.Quaternion(), x = new Vec(1,0,0)
  const head = find('Head.quaternion')
  for (let i=0; i<head.times.length; i++) {
    const p = head.times[i]/clip.duration
    const lean = catchPose ? ease(p,.061,.371)*(1-ease(p,.547,.929)) : 0
    tilt.setFromAxisAngle(x,-.102-.335*lean)
    pose.fromArray(head.values,i*4).premultiply(tilt).toArray(head.values,i*4)
  }
}

export async function createHero(outfit='maid') {
  const data = await requestModel(Object.hasOwn(outfits,outfit) ? outfit : 'maid')
  const { scene:model, animations } = await new GLTFLoader().parseAsync(data,'')
  const root = new THREE.Group()
  const body = paintCharacter(model)
  model.scale.setScalar(2.1/body.geometry.boundingBox.max.y)
  root.add(model)
  const poseHand = setupGrip(model,outfit)
  const mixer = new THREE.AnimationMixer(model)
  const actions = new Map()
  for (const clip of animations) {
    if (!Object.values(clips).includes(clip.name)) continue
    prepareClip(model,clip)
    actions.set(clip.name,mixer.clipAction(clip))
  }
  let active
  function update(dt, action='idle', progress=0) {
    const p = clamp(progress,0,1)
    const next = actions.get(clips[action]) || actions.get('Idle')
    if (next!==active) {
      for (const old of actions.values()) if (old!==active) old.stop()
      next.reset().play()
      if (active) {
        active.stopFading().setEffectiveWeight(1)
        next.crossFadeFrom(active,action==='catch' ? .055 : .105,false)
      }
      active = next
    }
    const timed = action==='catch' || action==='jump' || action==='cheer'
    active.paused = timed
    if (timed) {
      const position = action==='jump' ? .238+.415*p : p
      active.time = Math.min(.99999,position)*active.getClip().duration
    } else {
      active.timeScale = action==='idle' ? 1 : 1.38
    }
    mixer.update(dt)
    poseHand(action,p,mixer.time)
  }
  function dispose() {
    mixer.stopAllAction()
    mixer.uncacheRoot(model)
    const resources = new Set()
    model.traverse(obj => {
      if (obj.isMesh) {
        resources.add(obj.geometry)
        resources.add(obj.material)
        if (obj.skeleton) resources.add(obj.skeleton)
      }
    })
    for (const resource of resources) resource.dispose()
    root.removeFromParent()
  }
  update(0)
  return { root, update, dispose }
}
