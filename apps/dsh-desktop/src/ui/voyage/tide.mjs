const vertex = `#version 300 es
out vec2 uv;
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 2. : 0., gl_VertexID == 2 ? 2. : 0.);
  uv = vec2(p.x, 1. - p.y);
  gl_Position = vec4(p * 2. - 1., 0., 1.);
}`

const fragment = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 pixel;
uniform sampler2D sky, slopes;
uniform float aspect, clockTime, shift, zoom, advance;
uniform vec3 impact;

// Eye one unit above the sea. Intersect the view ray with the horizontal
// plane before evaluating the swell, so wavelengths shorten into the distance.
vec2 ray(vec2 st) { return vec2((st.x - .5) * aspect, st.y * .43); }
vec2 sea(vec2 v) { return vec2(v.x, 1.) / max(.003, v.y); }
vec2 gust(vec2 pos) { return texture(slopes, pos / 128.).rg - .5; }

void main() {
  vec2 v = ray(uv);
  vec2 p = sea(v);
  float t = clockTime;
  float edge = smoothstep(0., .024, v.y);
  vec2 q = p + vec2(0., .065*t + .34*advance);
  // Three crossed bands of wind ripples. Mip filtering attenuates the
  // frequencies smaller than a pixel, including at grazing incidence.
  vec2 a = gust(q * vec2(.92, 2.7) + vec2(.19, .34)*t);
  vec2 b = gust(q * vec2(2.8, 8.3) + vec2(-.33, -.91)*t + 1.7*a);
  vec2 c = gust(q * vec2(9., 23.) + vec2(.76, .59)*t + 1.4*b);
  vec2 slope = (a + .87*b + .69*c) * vec2(.031, .041);
  slope.y += .006*sin(3.5*q.y + 1.3*q.x + t) * smoothstep(.04, .16, v.y);

  float crest = 0.;
  if (impact.z >= 0. && impact.z < 1.65) {
    vec2 origin = ray(impact.xy);
    vec2 delta = (p - sea(origin)) * max(.003, origin.y);
    float r = length(delta);
    float wave = r - .29*(sqrt(impact.z + .01) - .1);
    float height = exp2(-490.*wave*wave) * (1. - smoothstep(.08, 1.65, impact.z))
                 * (1. - smoothstep(.009, .034, fwidth(r)));
    crest = height * cos(wave * 171.);
    slope += delta / max(.001, r) * (.059 * crest);
  }

  vec3 normal = normalize(vec3(slope.x * edge, 1., slope.y * edge));
  vec3 reflected = reflect(vec3(v.x, -v.y, 1.), normal);
  vec2 mirror = reflected.xy / reflected.z;
  float x = .5 + (uv.x - .5 - shift)/zoom;
  vec2 lookup = vec2(.5 + (mirror.x/aspect - shift)/zoom, .64 - abs(mirror.y)/zoom);
  vec3 cloud = textureLod(sky, lookup, 1.25 + 2.2*v.y).rgb;
  vec2 depthUV = vec2(x, .64 + .83*v.y/zoom) + vec2(.32, .55)*slope*edge;
  vec3 deep = textureLod(sky, depthUV, 1.35).rgb;
  float fresnel = .86 * pow(1. - v.y, 4.);
  vec3 water = mix(deep, cloud, edge*fresnel);

  // The low sun appears only on the facets facing its narrow strip of sky.
  float azimuth = (lookup.x - .5) / (.024 + v.y*.29);
  float elevation = (mirror.y - .012) / (.026 + v.y*.68);
  float gold = exp2(-azimuth*azimuth - elevation*elevation) * edge;
  water += vec3(1., .78, .40)*gold*.65 + vec3(.58, .88, 1.)*max(crest, 0.)*.32;
  pixel = vec4(water, 1.);
}`

// Tileable deterministic slope samples. The same small texture serves all
// wind scales, without computing a noise function for every fragment.
function wind() {
  const data = new Uint8Array(128 * 128 * 2)
  let seed = 521
  for (let i = 0; i < data.length; i++) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    data[i] = seed >>> 24
  }
  return data
}

export async function createTide(canvas, image) {
  const gl = canvas.getContext('webgl2', {
    alpha:false, antialias:false, depth:false,
    powerPreference:'low-power', failIfMajorPerformanceCaveat:true,
  })
  if (!gl) throw new Error('No accelerated sea surface')
  const program = gl.createProgram()
  for (const [kind, code] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(kind)
    gl.shaderSource(shader, code)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  gl.linkProgram(program)
  const asyncLink = gl.getExtension('KHR_parallel_shader_compile')
  while (asyncLink && !gl.isContextLost() && !gl.getProgramParameter(program, asyncLink.COMPLETION_STATUS_KHR)) {
    await new Promise(resolve => setTimeout(resolve, 12))
  }
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error('Sea shader unavailable')
  }
  gl.useProgram(program)
  const location = name => gl.getUniformLocation(program, name)
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
  gl.generateMipmap(gl.TEXTURE_2D)
  gl.activeTexture(gl.TEXTURE1)
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, 128, 128, 0, gl.RG, gl.UNSIGNED_BYTE, wind())
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
  gl.generateMipmap(gl.TEXTURE_2D)
  gl.uniform1i(location('slopes'), 1)
  const aspect = location('aspect'), clock = location('clockTime'), advance = location('advance')
  const offset = location('shift'), scale = location('zoom'), impact = location('impact')
  return ({time, shift, zoom, progress, ripple}) => {
    if (gl.isContextLost()) return
    gl.viewport(0, 0, canvas.width, canvas.height)
    gl.uniform1f(aspect, .43 * canvas.width / canvas.height)
    gl.uniform1f(clock, time)
    gl.uniform1f(offset, shift)
    gl.uniform1f(scale, zoom)
    gl.uniform1f(advance, progress)
    gl.uniform3f(impact, ripple?.x ?? 0, ripple?.y ?? 0, ripple?.age ?? -1)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    return true
  }
}
