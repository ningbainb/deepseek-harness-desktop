/** Decorate one live SDK service instance and restore its exact descriptor on disposal. */
export function decorateMethod<T extends object, K extends keyof T>(service: T, key: K, wrap: (original: T[K]) => T[K]): () => void {
  const before = Object.getOwnPropertyDescriptor(service, key)
  const wrapped = wrap(service[key])
  Object.defineProperty(service, key, { configurable: true, writable: true, value: wrapped })
  return () => {
    if (Object.getOwnPropertyDescriptor(service, key)?.value !== wrapped) return
    if (before) Object.defineProperty(service, key, before)
    else Reflect.deleteProperty(service, key)
  }
}
