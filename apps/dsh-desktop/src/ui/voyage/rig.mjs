// Dafeiyu Studio v3, 41 joints. The packed mesh has the same orthographic
// framing and shoe line as the offline renders, including during a jump.
const vertex = `#version 300 es
layout(location=0) in vec3 position;
layout(location=1) in vec3 normal;
layout(location=2) in vec3 color;
layout(location=3) in vec4 joints;
layout(location=4) in vec4 weights;
layout(location=5) in vec3 blink;
layout(location=6) in vec3 smile;
layout(location=7) in vec3 wink;
layout(location=8) in vec3 talk;
uniform mat4 skin[41];
uniform vec4 face;
uniform vec2 turn;
uniform float outline;
out vec3 pigment, n;
void main(){
  ivec4 j = ivec4(joints);
  mat4 bone = skin[j.x]*weights.x;
  if(weights.y>0.) bone += skin[j.y]*weights.y;
  if(weights.z>0.) bone += skin[j.z]*weights.z;
  if(weights.w>0.) bone += skin[j.w]*weights.w;
  mat3 view = mat3(turn.x,0.,-turn.y, 0.,1.,0., turn.y,0.,turn.x);
  vec3 p = position/16384. + blink*face.x + smile*face.y + wink*face.z + talk*face.w;
  p = view * (bone*vec4(p,1.)).xyz;
  n = normalize(view*mat3(bone)*normal);
  pigment = color;
  p.xy += n.xy*outline;
  gl_Position = vec4(p.x/.864, (p.y-.035*p.z)/1.08-.96, (outline-p.z)*.4, 1.);
}`

const fragment = `#version 300 es
precision highp float;
in vec3 pigment, n;
uniform float outline;
out vec4 outputColor;
void main(){
  vec3 N = normalize(n);
  vec3 halo = mix(vec3(.24,.57,1.),vec3(1.,.69,.36),smoothstep(.05,.76,N.x));
  if(outline>0.) {
    outputColor = vec4(mix(vec3(.08,.1,.23),halo,.06+.4*max(N.y,0.)),1.);
    return;
  }
  float light = dot(N,normalize(vec3(.54,.74,.57)));
  float key = smoothstep(-.16,.12, light);
  vec3 hue = mix(vec3(.78,.83,1.),vec3(1.,1.,1.04),key) * (.96+.11*max(0.,light)+.035*N.y);
  hue = mix(hue,mix(vec3(.99,.91,.94),vec3(1.02),key),smoothstep(.01,.11,pigment.r-pigment.b));
  float edge = pow(1.-clamp(N.z,0.,1.),3.);
  float shine = pow(max(0.,dot(N,normalize(vec3(.37,.62,1.)))),21.);
  vec3 rgb = pigment*hue + halo*edge*(.06+.64*max(N.y,.44*abs(N.x)));
  rgb += vec3(.11,.15,.21)*shine*smoothstep(.18,.45,pigment.b);
  outputColor = vec4(rgb,1.);
}`

function multiply(out, a, b) {
  for (let j = 0; j < 16; j += 4) {
    for (let i = 0; i < 4; i++) {
      out[i+j] = a[i]*b[j] + a[i+4]*b[j+1] + a[i+8]*b[j+2] + a[i+12]*b[j+3]
    }
  }
}

// All clips have unit scale. Normalized quaternion blending keeps the
// turning head, waving arm and running legs on one continuous skeleton.
function compose(m, q, p) {
  const x = q[0], y = q[1], z = q[2], w = q[3]
  const k = 2 / (x*x+y*y+z*z+w*w)
  m[0]=1-k*(y*y+z*z); m[1]=k*(x*y+z*w); m[2]=k*(x*z-y*w)
  m[4]=k*(x*y-z*w); m[5]=1-k*(x*x+z*z); m[6]=k*(y*z+x*w)
  m[8]=k*(x*z+y*w); m[9]=k*(y*z-x*w); m[10]=1-k*(x*x+y*y)
  m[12]=p[0]; m[13]=p[1]; m[14]=p[2]; m[15]=1
}

function rotate(q, axis, angle) {
  const b = (axis+1)%3, c = (axis+2)%3
  const s = Math.sin(angle/2), t = Math.cos(angle/2)
  const a = q[axis], d = q[b]
  q[axis] = a*t + q[3]*s
  q[3] = q[3]*t - a*s
  q[b] = d*t + q[c]*s
  q[c] = q[c]*t - d*s
}

function skeleton({ joints, clips }, bytes, base) {
  const matrices = new Float32Array(joints.length*16)
  const hips = new Float32Array(3)
  for (const [i,j] of joints.entries()) {
    j.world = new Float32Array(16)
    j.skin = matrices.subarray(i*16,i*16+16)
    j.pose = new Float32Array(4)
  }
  for (const c of Object.values(clips)) {
    c.rotations = new Int16Array(bytes,base+c.rotations,c.frames*joints.length*4)
    c.hips = new Float32Array(bytes,base+c.hips,c.frames*3)
  }

  function sample(clip, phase, amount) {
    if (amount <= 0) return
    const frame = (clip.frames-1)*Math.max(0,Math.min(1,phase))
    const first = Math.floor(frame), last = Math.min(first+1,clip.frames-1)
    const b = amount * (frame-first), a = amount-b
    const { rotations, hips: move } = clip
    for (let i=0;i<3;i++) hips[i] += move[first*3+i]*a + move[last*3+i]*b
    const stride = joints.length*4
    for (let j=0;j<joints.length;j++) {
      const q = joints[j].pose
      for (let i=0;i<4;i++) {
        q[i] += rotations[first*stride + j*4+i]*a + rotations[last*stride + j*4+i]*b
      }
    }
  }
  const local = new Float32Array(16)
  return ({ time, stride, run, jump, air, wave, wavePhase, yaw, pitch, tilt }) => {
    for (const joint of joints) joint.pose.fill(0)
    hips.fill(0)
    const ground = (1-air)*(1-wave)
    sample(clips.Idle, time/4.1%1, ground*(1-run))
    sample(clips.Run, stride, ground*run)
    sample(clips.Jump, .085+jump*.735, air*(1-wave))
    sample(clips.Wave, wavePhase, wave)
    // The water surface owns altitude. Keep the anticipation and landing.
    if (air > 0) hips[1] = Math.min(hips[1],.538)
    for (const j of joints) {
      const q = j.pose
      if (j.name === 'Head' || j.name === 'Neck') {
        const k = j.name === 'Head' ? .68 : .32
        rotate(q, 1, yaw*k)
        rotate(q, 0, pitch*k)
        rotate(q, 2, tilt*k)
      }
      compose(local, q, j.name === 'Hips' ? hips : j.position)
      if (j.parent < 0) j.world.set(local)
      else multiply(j.world, joints[j.parent].world, local)
      multiply(j.skin, j.world, j.inverseBindMatrix)
    }
    return matrices
  }
}

function createMesh(gl, mesh, bytes, base) {
  const vao = gl.createVertexArray()
  gl.bindVertexArray(vao)
  const attribute = (at, offset, size, type, normalized = false) => {
    const length = mesh.vertexCount * size * (type === gl.SHORT ? 2 : 1)
    gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer())
    gl.bufferData(gl.ARRAY_BUFFER,new Uint8Array(bytes,base+offset,length),gl.STATIC_DRAW)
    gl.vertexAttribPointer(at,size,type,normalized,0,0)
    gl.enableVertexAttribArray(at)
  }
  attribute(0,mesh.position,3,gl.SHORT)
  attribute(1,mesh.normal,3,gl.BYTE,true)
  attribute(2,mesh.color,3,gl.UNSIGNED_BYTE,true)
  attribute(3,mesh.joints,4,gl.UNSIGNED_BYTE)
  attribute(4,mesh.weights,4,gl.UNSIGNED_BYTE,true)
  mesh.morphs.forEach((offset,i) => attribute(i+5,offset,3,gl.SHORT,true))
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,gl.createBuffer())
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,new Uint16Array(bytes,base+mesh.indices,mesh.indexCount),gl.STATIC_DRAW)
  return () => {
    gl.bindVertexArray(vao)
    gl.drawElements(gl.TRIANGLES,mesh.indexCount,gl.UNSIGNED_SHORT,0)
  }
}

export async function loadRig(canvas,bytes) {
  const length = new DataView(bytes).getUint32(0,true)
  const model = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes,4,length)))
  if (model.studioVersion !== 3 || model.joints.length !== 41) throw new Error('Incompatible character rig')
  const base = length+4
  const pose = skeleton(model,bytes,base)
  const gl = canvas.getContext('webgl2', { alpha:true, antialias:true, powerPreference:'low-power', failIfMajorPerformanceCaveat:true })
  if (!gl) throw new Error('No accelerated context')
  const program = gl.createProgram()
  for (const [type,source] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]) {
    const shader = gl.createShader(type)
    gl.shaderSource(shader,source)
    gl.compileShader(shader)
    gl.attachShader(program,shader)
    gl.deleteShader(shader)
  }
  gl.linkProgram(program)
  const parallel = gl.getExtension('KHR_parallel_shader_compile')
  while (parallel && !gl.isContextLost() && !gl.getProgramParameter(program,parallel.COMPLETION_STATUS_KHR)) {
    await new Promise(resolve => setTimeout(resolve, 12))
  }
  if (!gl.getProgramParameter(program,gl.LINK_STATUS)) {
    throw new Error('Character shader unavailable')
  }
  gl.useProgram(program)
  gl.enable(gl.CULL_FACE)
  gl.enable(gl.DEPTH_TEST)
  const body = createMesh(gl,model.body,bytes,base)
  const face = createMesh(gl,model.face,bytes,base)
  const uniform = name => gl.getUniformLocation(program,name)
  const skin = uniform('skin[0]'), expression = uniform('face')
  const turn = uniform('turn'), outline = uniform('outline')
  return state => {
    if (gl.isContextLost()) return null
    gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT)
    gl.uniformMatrix4fv(skin,false,pose(state))
    gl.uniform4fv(expression,state.face)
    gl.uniform2f(turn,Math.cos(state.heading),Math.sin(state.heading))
    gl.cullFace(gl.BACK)
    gl.uniform1f(outline,0)
    body()
    face()
    gl.cullFace(gl.FRONT)
    gl.uniform1f(outline,.009)
    body()
    return true
  }
}
