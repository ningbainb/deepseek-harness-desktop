// Both the desktop projection and its E2E fetch gate must match the same exact routes.
export function isModelCatalogPath(pathname) {
  return pathname === '/api/models/catalog' || pathname === '/api/session/modelCatalog'
}
