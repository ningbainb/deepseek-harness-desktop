// Coordinates inside a building are relative to its ground level. Local +Z is its front.
export function buildLandmarks({ THREE: T, add, ground, shadow, block }) {
  const pi = Math.PI, tau = pi * 2
  const chalk = 0xfff4d6, white = 0xfffcf2, gold = 0xffbc42, honey = 0xffdc79
  const red = 0xe95745, scarlet = 0xcb3b3c, pink = 0xff8871
  const timber = 0x7a4540, cocoa = 0x553440, oak = 0xc77c4e, sand = 0xe6bd87
  const slate = 0x2e4461, navy = 0x214572, blue = 0x3386c0, glass = 0x69cfea
  const stone = 0xb99783, leaf = 0x459756, lime = 0x8ec845
  const materials = new Map()
  const up = new T.Vector3(0, 1, 0)
  const cube = new T.BoxGeometry(1, 1, 1)
  const pebble = new T.IcosahedronGeometry(1, 0)
  const village = new T.Group(), rotor = new T.Group()

  function place(parent, obj, x, y, z) {
    obj.position.set(x, y, z)
    parent.add(obj)
    return obj
  }
  function group(parent, x = 0, y = 0, z = 0, yaw = 0) {
    const item = place(parent, new T.Group(), x, y, z)
    item.rotation.y = yaw
    return item
  }
  function mesh(parent, geometry, mat, x, y, z) {
    if (!materials.has(mat)) materials.set(mat, new T.MeshLambertMaterial({ color: mat }))
    return place(parent, new T.Mesh(geometry, materials.get(mat)), x, y, z)
  }
  function box(parent, mat, x, y, z, w, h, d, angle = 0) {
    const item = mesh(parent, cube, mat, x, y, z)
    item.scale.set(w, h, d)
    item.rotation.z = angle
    return item
  }
  function bead(parent, mat, x, y, z, w, h = w, d = w) {
    const item = mesh(parent, pebble, mat, x, y, z)
    item.scale.set(w, h, d)
    return item
  }
  function drum(parent, mat, y, h, r, rTop = r, sides = 20, x = 0, z = 0) {
    return mesh(parent, new T.CylinderGeometry(rTop, r, h, sides), mat, x, y, z)
  }
  function badge(parent, mat, x, y, z, radius, thickness = 0.08, sides = 16) {
    const item = drum(parent, mat, y, thickness, radius, radius, sides, x, z)
    item.rotation.x = pi / 2
    return item
  }
  function beam(parent, mat, a, b, width, depth = width) {
    const d = new T.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2])
    const item = box(parent, mat, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2,
      (a[2] + b[2]) / 2, width, d.length(), depth)
    item.quaternion.setFromUnitVectors(up, d.normalize())
    return item
  }
  function site(x, z, radius, yaw) {
    shadow(x + 0.4, z - 0.3, radius * 1.65, radius * 1.36, 0.35)
    block(x, z, radius)
    return group(village, x, ground(x, z), z, yaw)
  }
  function radial(parent, angle, radius, y = 0) {
    return group(parent, Math.sin(angle) * radius, y, Math.cos(angle) * radius, angle)
  }
  function flowerBox(parent, x, y, z, size = 1.1) {
    const tray = group(parent, x, y, z)
    tray.scale.setScalar(size)
    box(tray, timber, 0, -0.03, 0, 1.26, 0.28, 0.43)
    box(tray, oak, 0, 0.045, 0, 1.32, 0.12, 0.47)
    for (let i = -2; i <= 2; i++) {
      const h = 0.16 + Math.cos(i * 3) * 0.05
      bead(tray, i % 2 ? leaf : lime, i * 0.245, h, 0, 0.27, 0.21, 0.28)
      bead(tray, [red, gold, white, pink, red][i + 2], i * 0.248, h + 0.13, 0.15, 0.127)
    }
  }
  function archedDoor(parent, color, trim, z, x = 0) {
    const face = group(parent, x, 0, z)
    for (const [r, depth, paint] of [[0.91, 0, trim], [0.76, 0.08, cocoa], [0.7, 0.15, color]]) {
      badge(face, paint, 0, 1.55, depth, r, 0.16, 20)
      box(face, paint, 0, 0.75, depth + 0.002, r * 2, 1.61, 0.16)
    }
    for (const i of [-2, -1, 0, 1, 2]) box(face, navy, i * 0.24, 0.76, 0.235, 0.013, 1.4, 0.01)
    box(face, trim, 0, 1.45, 0.25, 1.37, 0.095, 0.09)
    badge(face, gold, 0, 1.78, 0.26, 0.23)
    badge(face, navy, 0, 1.78, 0.31, 0.17)
    badge(face, glass, -0.045, 1.82, 0.355, 0.08, 0.025)
    bead(face, gold, 0.44, 0.85, 0.3, 0.1)
    box(face, stone, 0, -0.08, 0.27, 2.14, 0.42, 0.95)
    box(face, chalk, 0, 0.14, 0.27, 2.22, 0.095, 1.0)
  }
  function lifeRing(parent, x, y, z) {
    const ring = group(parent, x, y, z)
    for (let i = 0; i < 8; i++) {
      const arc = mesh(ring, new T.TorusGeometry(0.385, 0.113, 7, 4, pi / 4),
        i % 2 ? white : red, 0, 0, 0)
      arc.rotation.z = i * pi / 4 + pi / 8
    }
    box(ring, timber, 0, 0.39, -0.06, 0.15, 0.36, 0.19)
    box(ring, sand, 0, 0.51, 0.018, 0.08, 0.17, 0.12)
  }
  function lantern(parent, x, y, z) {
    const lamp = group(parent, x, y, z)
    box(lamp, timber, 0, 0.66, 0, 0.085, 0.11, 0.64)
    box(lamp, slate, 0, 0.48, 0.24, 0.047, 0.39, 0.047)
    drum(lamp, slate, 0.31, 0.23, 0.31, 0.077, 6, 0, 0.24)
    drum(lamp, honey, -0.02, 0.49, 0.19, 0.243, 6, 0, 0.24)
    drum(lamp, slate, -0.29, 0.085, 0.216, 0.236, 6, 0, 0.24)
    bead(lamp, gold, 0, -0.36, 0.24, 0.077)
  }
  function windowPane(parent, x, y, z, border, flowers = false, shutters = false) {
    const frame = group(parent, x, y, z)
    box(frame, border, 0, 0, 0, 1.02, 1.4, 0.18)
    box(frame, navy, 0, 0, 0.105, 0.84, 1.2, 0.04)
    box(frame, glass, 0, -0.22, 0.13, 0.8, 0.7, 0.02)
    for (const sign of [-1, 1]) {
      if (shutters) {
        box(frame, blue, sign * 0.71, 0, 0, 0.33, 1.32, 0.12)
        for (const h of [-0.4, 0.4]) box(frame, navy, sign * 0.71, h, 0.08, 0.33, 0.085, 0.065)
      }
    }
    box(frame, chalk, 0, 0, 0.157, 0.068, 1.22, 0.06)
    box(frame, chalk, 0, 0, 0.157, 0.85, 0.07, 0.06)
    box(frame, border, 0, -0.69, 0.05, 1.22, 0.13, 0.31)
    if (flowers) flowerBox(frame, 0, -0.69, 0.27)
  }
  function railing(parent, y, radius, mat, count) {
    const h = 0.83
    for (let i = 0; i < count; i++) {
      const theta = tau * i / count
      const rail = radial(parent, theta, radius, y)
      box(rail, mat, 0, h * 0.5, 0, 0.09, h, 0.09)
      const horizontal = radial(parent, theta + pi / count, radius * Math.cos(pi / count), y)
      box(horizontal, mat, 0, h, 0, radius * 2 * Math.sin(pi / count) + 0.04, 0.095, 0.12)
    }
  }
  function pennant(parent, h, color) {
    drum(parent, timber, h + 0.74, 1.56, 0.05, 0.046, 7)
    bead(parent, gold, 0, h + 1.57, 0, 0.12)
    const flag = drum(parent, color, h + 1.09, 1.26, 0.39, 0.025, 4, 0.63)
    flag.rotation.z = -pi / 2
    flag.scale.z = 0.14
  }
  function bunting(x1, z1, x2, z2) {
    const a = ground(x1, z1) + 3.48, b = ground(x2, z2) + 3.48
    for (const [x, y, z] of [[x1, a, z1], [x2, b, z2]]) {
      drum(village, oak, y - 1.77, 4.22, 0.075, 0.065, 7, x, z)
      bead(village, gold, x, y + 0.35, z, 0.13)
      block(x, z, 0.11)
    }
    const count = 11, colors = [red, gold, white, blue, pink]
    const point = t => [x1 + (x2 - x1) * t, a + (b - a) * t - Math.sin(t * pi) * 0.55, z1 + (z2 - z1) * t]
    for (let i = 0; i < count; i++) {
      const p = point((i + 0.5) / count)
      beam(village, timber, point(i / count), point((i + 1) / count), 0.031)
      const flag = drum(village, colors[i % colors.length], p[1] - 0.23, 0.47,
        0.01, 0.255, 4, p[0], p[2])
      flag.scale.z = 0.13
      flag.rotation.y = -Math.atan2(z2 - z1, x2 - x1)
    }
  }

  function windmill() {
    const tower = site(-9, -13, 2.56, 0.115)
    drum(tower, stone, -0.35, 1.48, 2.7, 2.54)
    drum(tower, chalk, 5.05, 9.68, 2.48, 1.56)
    drum(tower, sand, 0.54, 0.24, 2.5, 2.46)
    drum(tower, white, 0.74, 0.21, 2.48, 2.45)
    // The broad belt and supporting outriggers make the gallery readable from afar.
    drum(tower, timber, 5.22, 0.34, 2.1, 2.75)
    drum(tower, oak, 5.43, 0.13, 2.8)
    railing(tower, 5.49, 2.63, timber, 20)
    for (let i = 0; i < 12; i++) {
      const strut = radial(tower, i * tau / 12, 2.03)
      beam(strut, timber, [0, 4.47, 0], [0, 5.28, 0.68], 0.15)
      if (i % 2) {
        // Occasional exposed stone between the windows.
        const wall = radial(tower, i * tau / 12, 0)
        for (const base of [3.92, 8.03]) {
          box(wall, 0xecccab, 0, base, 2.45 - base * 0.095, 0.48, 0.17, 0.15)
          box(wall, 0xf0d9bb, -0.25, base - 0.21, 2.468 - base * 0.095, 0.38, 0.15, 0.15)
        }
      }
    }
    archedDoor(tower, blue, timber, 2.37)
    for (let i = 0; i < 6; i++) {
      const a = i * tau / 6
      windowPane(radial(tower, a, 2.15), 0, 3.52, 0, timber, true, true)
      windowPane(radial(tower, a + pi / 6, 1.83), 0, 6.85, 0, timber)
      if (i !== 0) windowPane(radial(tower, a, 2.37), 0, 1.61, 0, timber, true)
    }
    for (const side of [-1, 1]) {
      for (let j = 0; j < 13; j++) {
        const w = 0.23 + Math.cos(j * 7) * 0.07
        const path = radial(tower, side * (0.59 + Math.sin(j * 0.7) * 0.12), 2.48 - 0.023 * j)
        bead(path, j % 3 ? leaf : lime, 0, j * 0.21 + 0.3, 0.02, w, 0.26, 0.21)
        if (j % 2) bead(path, j % 3 ? pink : white, 0.09, j * 0.21 + 0.36, 0.2, 0.124)
      }
    }
    // Coral shingles, brass finial and pennant.
    drum(tower, timber, 9.53, 0.36, 1.73, 2.07)
    drum(tower, sand, 9.74, 0.13, 2.13)
    drum(tower, scarlet, 9.91, 0.25, 2.28, 2.06)
    drum(tower, red, 10.77, 1.57, 2.19, 1)
    drum(tower, scarlet, 11.57, 0.16, 1.13, 1.04)
    drum(tower, red, 12.25, 1.29, 1.09, 0.1)
    bead(tower, gold, 0, 12.96, 0, 0.24)
    pennant(tower, 12.91, blue)
    badge(tower, timber, 0, 8.56, 2.24, 0.32, 1.77)
    tower.updateWorldMatrix(true, false)
    rotor.position.copy(tower.localToWorld(new T.Vector3(0, 8.56, 3.14)))
    rotor.quaternion.copy(tower.quaternion)
    for (let i = 0; i < 4; i++) {
      const sail = group(rotor)
      sail.rotation.z = i * pi / 2
      // Light canvas on one side of the spar leaves a dark, sharp leading edge.
      box(sail, timber, 0, 2.69, 0, 0.17, 5.5, 0.18)
      box(sail, chalk, 0.54, 3.45, -0.045, 1.05, 3.78, 0.065)
      box(sail, oak, 1.05, 3.45, 0, 0.07, 3.87, 0.083)
      box(sail, red, 0.55, 5.07, 0, 0.99, 0.26, 0.093)
      for (let j = 0; j <= 7; j++) {
        box(sail, j % 7 ? sand : timber, 0.55, 1.56 + j * 0.54, 0.029, 1.15,
          j % 7 ? 0.044 : 0.085, 0.12)
      }
      beam(sail, oak, [0, 0.73, 0.01], [1.04, 1.59, 0.01], 0.089)
      box(sail, gold, 0, 1.04, 0, 0.22, 0.16, 0.22)
    }
    badge(rotor, cocoa, 0, 0, 0, 0.51, 0.41)
    badge(rotor, gold, 0, 0, 0.23, 0.39, 0.14)
    badge(rotor, red, 0, 0, 0.34, 0.24, 0.12)
    bead(rotor, honey, 0, 0, 0.42, 0.14)
  }

  function cottage(x, z, yaw, store) {
    const house = site(x, z, store ? 3.25 : 2.65, yaw)
    const w = store ? 6.25 : 4.6, d = store ? 4.35 : 3.55
    const facade = d / 2, eaves = 3.24, peak = eaves + w * 0.35
    const roofColor = store ? 0x208a9e : red, ridgeColor = store ? navy : scarlet
    box(house, stone, 0, -0.35, 0, w + 0.12, 1.4, d + 0.12)
    box(house, store ? honey : chalk, 0, 1.78, 0, w, 2.92, d)
    const gable = drum(house, store ? chalk : sand, eaves + w * 0.35 / 3, d, 1, 1, 3)
    gable.rotation.x = -pi / 2
    gable.scale.set(w / Math.sqrt(3), 1, w * 0.35 / 1.5)
    const angle = Math.atan(0.7), length = (w / 2 + 0.46) / Math.cos(angle)
    for (const sign of [-1, 1]) {
      const roof = group(house, 0, peak, 0)
      roof.rotation.z = -angle * sign
      box(roof, ridgeColor, sign * length / 2, 0, 0, length, 0.23, d + 0.78)
      for (let i = 0; i < 5; i++) {
        box(roof, roofColor, sign * length * (i + 0.5) / 5, 0.16, 0, length / 5 + 0.08,
          0.12, d + 0.91, -sign * 0.075)
      }
      for (const end of [-1, 1]) {
        box(roof, chalk, sign * length / 2, -0.02, end * (facade + 0.4), length, 0.15, 0.09)
        box(house, timber, sign * (w / 2 - 0.045), 1.73, end * facade, 0.18, 3.24, 0.16)
        const corner = house.localToWorld(new T.Vector3(sign * (w / 2 - 0.27), 0, end * (facade - 0.24)))
        block(corner.x, corner.z, 0.45)
      }
      const face = group(house, 0, 0, sign * facade, sign > 0 ? 0 : pi)
      box(face, timber, 0, eaves, 0, w + 0.14, 0.175, 0.23)
      badge(face, timber, 0, eaves + 0.59, 0.06, 0.455)
      badge(face, gold, 0, eaves + 0.59, 0.118, 0.369)
      badge(face, glass, 0, eaves + 0.59, 0.164, 0.284)
      for (const end of [-1, 1]) {
        windowPane(face, end * w * 0.316, 1.58, 0.04, timber, true, store)
        const side = group(house, end * w / 2, 0, sign * d * 0.26, end * pi / 2)
        windowPane(side, 0, 1.62, 0, timber, true)
      }
      if (sign > 0) archedDoor(face, store ? 0x278e90 : blue, timber, 0.05)
    }
    box(house, ridgeColor, 0, peak + 0.142, 0, 0.33, 0.32, d + 1.01)
    box(house, timber, -1.44, peak - 0.31, -0.85, 0.61, 2.3, 0.7)
    box(house, sand, -1.44, peak + 0.85, -0.85, 0.76, 0.2, 0.81)
    if (!store) return
    for (const side of [-1, 1]) {
      const wall = group(house, side * w / 2, 0, 0, side * pi / 2)
      lifeRing(wall, 0, 1.66, 0.155)
      lantern(house, side * 2.896, 1.96, facade + 0.17)
    }
    const awning = group(house, 0, 3.22, facade + 0.65)
    for (let i = -6; i <= 6; i++) {
      const paint = i % 2 ? white : red
      const cloth = box(awning, paint, i * 0.49, -0.21, 0, 0.49, 0.09, 1.46)
      cloth.rotation.x = 0.32
      box(awning, paint, i * 0.49, -0.487, 0.67, 0.49, 0.18, 0.077)
      badge(awning, paint, i * 0.49, -0.562, 0.67, 0.244, 0.085, 12)
    }
    // Carved blue whale shop emblem.
    const sign = group(house, 0, eaves + 0.92, facade + 0.25)
    badge(sign, timber, 0, 0, 0, 0.91, 0.22)
    badge(sign, chalk, 0, 0, 0.121, 0.824)
    bead(sign, blue, -0.09, -0.05, 0.177, 0.62, 0.42, 0.164)
    bead(sign, white, -0.12, -0.247, 0.236, 0.44, 0.16, 0.14)
    bead(sign, navy, -0.4, 0.04, 0.3, 0.082)
    for (const s of [-1, 1]) {
      bead(sign, blue, 0.49 + s * 0.097, 0.19, 0.24, 0.12, 0.24, 0.09).rotation.z = -s * 0.74
      bead(sign, glass, -0.13 + s * 0.115, 0.48, 0.21, 0.068, 0.141, 0.08).rotation.z = -s * 0.66
    }
  }

  function lighthouse() {
    const tower = site(27, -29, 2.15, -0.76)
    drum(tower, stone, -0.22, 1.56, 2.45, 2.14)
    for (let i = 0; i < 5; i++) {
      drum(tower, i % 2 ? red : white, 1.7 + i * 2.4, 2.4, 2.08 - 0.168 * i, 1.912 - 0.168 * i)
      if (i) {
        for (let j = 0; j < 3; j++) {
          const frame = radial(tower, tau * j / 3 + i * 0.51, 1.997 - i * 0.168, 1.75 + i * 2.4)
          badge(frame, navy, 0, 0, 0, 0.41, 0.14)
          badge(frame, gold, 0, 0, 0.07, 0.313)
          badge(frame, glass, 0, 0, 0.11, 0.225)
        }
      }
    }
    archedDoor(tower, blue, navy, 2)
    for (const side of [-1, 1]) {
      const wall = radial(tower, side * 0.87, 1.976)
      lifeRing(wall, 0, 1.57, 0.155)
    }
    drum(tower, navy, 12.58, 0.43, 1.3, 1.99)
    drum(tower, chalk, 12.91, 0.23, 2.03)
    railing(tower, 13.01, 1.88, slate, 16)
    drum(tower, navy, 13.34, 0.64, 1.26)
    drum(tower, honey, 14.44, 1.6, 1.16)
    drum(tower, white, 14.37, 0.59, 1.17)
    for (let i = 0; i < 8; i++) box(radial(tower, tau * i / 8, 1.16), slate, 0, 14.44, 0, 0.11, 1.72, 0.14)
    drum(tower, navy, 15.24, 0.21, 1.39)
    drum(tower, red, 15.98, 1.31, 1.51, 0.14)
    bead(tower, gold, 0, 16.67, 0, 0.23)
    pennant(tower, 16.67, red)
  }

  function observatory() {
    const dome = site(29, 21, 3.45, -0.72)
    const violet = 0x68508e, lilac = 0xb49cd9, plum = 0x493870
    drum(dome, stone, -0.13, 1.63, 3.59, 3.37)
    drum(dome, 0xffeddc, 2.63, 4.15, 3.34, 3.28)
    drum(dome, lilac, 0.77, 0.32, 3.41)
    archedDoor(dome, violet, plum, 3.35)
    for (let i = 0; i < 10; i++) {
      const wall = radial(dome, tau * i / 10, 3.29)
      if (i) windowPane(wall, 0, 2.23, 0, violet, i % 2)
      box(wall, gold, 0, 3.79, 0, 0.3, 0.3, 0.15, pi / 4)
      const column = radial(dome, tau * (i + 0.5) / 10, 3.31)
      box(column, lilac, 0, 2.41, 0, 0.29, 4.36, 0.23)
    }
    drum(dome, violet, 4.51, 0.32, 3.5, 3.78)
    drum(dome, gold, 4.72, 0.12, 3.76)
    drum(dome, plum, 5.02, 0.49, 3.56)
    const turret = group(dome, 0, 5.25, 0, 1.06)
    mesh(turret, new T.SphereGeometry(3.35, 30, 9, 0, tau, 0, pi / 2), lilac, 0, 0, 0)
    for (let i = 0; i < 10; i++) {
      const rib = radial(turret, i * tau / 10, 0)
      const trim = mesh(rib, new T.TorusGeometry(3.35, 0.067, 5, 13, pi / 2), violet, 0, 0, 0)
      trim.rotation.y = -pi / 2
    }
    drum(turret, violet, 3.31, 0.2, 0.64, 0.54)
    bead(turret, gold, 0, 3.66, 0, 0.4)
    const scope = group(turret)
    scope.rotation.x = pi / 2 - 0.59
    drum(scope, plum, 3.26, 0.66, 1.2, 1.15)
    drum(scope, gold, 3.68, 0.19, 1.16)
    drum(scope, navy, 4.94, 2.6, 0.84, 0.99)
    drum(scope, gold, 4.25, 0.15, 0.96)
    drum(scope, gold, 5.56, 0.19, 1.04)
    drum(scope, violet, 6.23, 0.49, 1.11)
    drum(scope, gold, 6.52, 0.12, 1.16)
    drum(scope, navy, 6.61, 0.13, 0.98)
    drum(scope, glass, 6.69, 0.11, 0.86)
    bead(scope, white, -0.33, 6.752, 0.31, 0.21, 0.056, 0.128)
  }

  windmill()
  cottage(-17, -15, 0.34, false)
  bunting(-19.2, -12, -12.25, -10.27)
  lighthouse()
  cottage(-30, 22, 0.46, true)
  observatory()
  add(village)

  // One dynamic draw call for all four windmill blades, including their trim.
  const positions = [], colors = [], p = new T.Vector3()
  const worldPosition = rotor.position.clone(), rotation = rotor.quaternion.clone()
  rotor.position.set(0, 0, 0)
  rotor.quaternion.identity()
  rotor.updateMatrixWorld(true)
  rotor.traverse(obj => {
    if (!obj.isMesh) return
    const { index, attributes } = obj.geometry
    const color = obj.material.color
    const count = index ? index.count : attributes.position.count
    for (let i = 0; i < count; i++) {
      p.fromBufferAttribute(attributes.position, index ? index.getX(i) : i).applyMatrix4(obj.matrixWorld)
      positions.push(p.x, p.y, p.z)
      colors.push(color.r, color.g, color.b)
    }
  })
  const sails = new T.BufferGeometry()
  sails.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  sails.setAttribute('color', new T.Float32BufferAttribute(colors, 3))
  sails.computeVertexNormals()
  const dynamic = new T.Group()
  dynamic.position.copy(worldPosition)
  dynamic.quaternion.copy(rotation)
  const blades = new T.Mesh(sails, new T.MeshLambertMaterial({ vertexColors: true }))
  dynamic.add(blades)
  function update(t) {
    blades.rotation.z = 0.68 - t * 0.31
  }
  update(0)
  return { update, dynamic }
}
