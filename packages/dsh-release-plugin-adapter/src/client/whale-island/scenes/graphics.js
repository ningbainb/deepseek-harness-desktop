import {lifetime} from './bridge.js'

// The renderer owns a dedicated WebGL context in this iframe. Objects share
// geometry, materials and texture maps, so release each resource only once.
export function ownRenderer(renderer, scene, extra = []) {
  lifetime.addEventListener('abort', () => {
    const resources = new Set(extra)
    scene.traverse(node => {
      if (node.geometry) resources.add(node.geometry)
      if (node.skeleton) resources.add(node.skeleton)
      if (Array.isArray(node.material)) {
        for (const material of node.material) resources.add(material)
      } else if (node.material) resources.add(node.material)
    })
    for (const resource of resources) {
      if (!resource.isMaterial) continue
      for (const value of Object.values(resource)) {
        if (value?.isTexture) resources.add(value)
      }
      for (const uniform of Object.values(resource.uniforms ?? {})) {
        if (uniform.value?.isTexture) resources.add(uniform.value)
      }
    }
    scene.clear()
    for (const resource of resources) resource.dispose()
    renderer.dispose()
    renderer.forceContextLoss()
  }, {once:true})
}
