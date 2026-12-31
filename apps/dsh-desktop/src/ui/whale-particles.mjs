import { launchHidden } from './startup-progress.mjs'

// official DeepSeek whale silhouette (website/official-whale.svg, viewBox 0 0 50 50)
export const OFFICIAL_WHALE_PATH = 'M48.8354 10.0479C48.3232 9.79199 48.1025 10.2798 47.8032 10.5278C47.7007 10.6079 47.6143 10.7119 47.5273 10.8076C46.7793 11.624 45.9048 12.1597 44.7622 12.0957C43.0923 12 41.666 12.5356 40.4058 13.8398C40.1377 12.2319 39.2476 11.272 37.8926 10.6558C37.1836 10.3359 36.4668 10.0156 35.9702 9.31982C35.6235 8.82373 35.5293 8.27197 35.356 7.72754C35.2456 7.3999 35.1353 7.06396 34.7651 7.00781C34.3633 6.94385 34.2056 7.2876 34.0479 7.57568C33.418 8.75195 33.1733 10.0479 33.1973 11.3599C33.2524 14.312 34.4736 16.6641 36.8999 18.3359C37.1758 18.5278 37.2466 18.7197 37.1597 19C36.9946 19.5757 36.7974 20.1357 36.624 20.7119C36.5137 21.0801 36.3486 21.1597 35.9624 21C34.6309 20.4321 33.481 19.5918 32.4644 18.5757C30.7393 16.8721 29.1792 14.9917 27.2334 13.52C26.7764 13.1758 26.3193 12.856 25.8467 12.5518C23.8618 10.584 26.1069 8.96777 26.627 8.77588C27.1704 8.57568 26.8159 7.8877 25.0591 7.896C23.3022 7.90381 21.6953 8.50391 19.647 9.30371C19.3477 9.42383 19.0322 9.51172 18.7095 9.58398C16.8501 9.22363 14.9199 9.14355 12.9033 9.37598C9.10596 9.80762 6.07275 11.6396 3.84326 14.7681C1.16455 18.5278 0.53418 22.7998 1.30664 27.2559C2.11768 31.9521 4.46582 35.8398 8.07373 38.8799C11.8159 42.0322 16.1255 43.5762 21.041 43.2803C24.0269 43.104 27.3516 42.6963 31.1016 39.4561C32.0469 39.936 33.0396 40.1279 34.686 40.272C35.9546 40.3921 37.1758 40.208 38.1211 40.0078C39.6021 39.688 39.4995 38.2881 38.9639 38.0322C34.623 35.9678 35.5762 36.8081 34.71 36.1279C36.9155 33.4639 40.2402 30.6958 41.54 21.728C41.6426 21.0161 41.5557 20.5679 41.54 19.9917C41.5322 19.6396 41.6108 19.5039 42.0049 19.4639C43.0923 19.3359 44.1479 19.0317 45.1167 18.4878C47.9292 16.9199 49.064 14.3438 49.3315 11.2559C49.3711 10.7837 49.3237 10.2959 48.8354 10.0479ZM24.3262 37.8398C20.1196 34.4639 18.0791 33.3521 17.2358 33.3999C16.4482 33.4482 16.5898 34.3682 16.7632 34.9678C16.9443 35.5601 17.1812 35.9683 17.5117 36.4878C17.7402 36.832 17.8979 37.3442 17.2832 37.728C15.9282 38.584 13.5728 37.4399 13.4624 37.3838C10.7207 35.7358 8.42822 33.5601 6.81348 30.584C5.25342 27.7197 4.34766 24.6479 4.19775 21.3677C4.1582 20.5757 4.38672 20.2959 5.15869 20.1519C6.17529 19.96 7.22314 19.9199 8.23926 20.0718C12.5327 20.7119 16.1885 22.6719 19.2529 25.7759C21.002 27.5439 22.3252 29.6558 23.6885 31.7202C25.1377 33.9121 26.6978 36 28.6831 37.7119C29.3843 38.312 29.9434 38.7681 30.479 39.104C28.8643 39.2881 26.1699 39.3281 24.3262 37.8398ZM26.3433 24.6001C26.3433 24.248 26.6191 23.9678 26.9658 23.9678C27.0444 23.9678 27.1152 23.9839 27.1782 24.0078C27.2651 24.04 27.3438 24.0879 27.4067 24.1602C27.5171 24.272 27.5801 24.4321 27.5801 24.6001C27.5801 24.9521 27.3042 25.2319 26.9575 25.2319C26.6108 25.2319 26.3433 24.9521 26.3433 24.6001ZM32.6064 27.8799C32.2046 28.0479 31.8027 28.1919 31.4165 28.208C30.8179 28.2397 30.1641 27.9922 29.8096 27.688C29.2583 27.2158 28.8643 26.9521 28.6987 26.1279C28.6279 25.7759 28.6675 25.2319 28.7305 24.9199C28.8721 24.248 28.7144 23.8159 28.2495 23.4238C27.8716 23.104 27.3911 23.0161 26.8633 23.0161C26.666 23.0161 26.4849 22.9277 26.3511 22.856C26.1304 22.7441 25.9492 22.4639 26.1226 22.1201C26.1777 22.0078 26.4458 21.7358 26.5088 21.688C27.2256 21.272 28.0527 21.4077 28.8169 21.7197C29.5259 22.0161 30.0615 22.5601 30.834 23.3281C31.6216 24.2559 31.7632 24.5117 32.2124 25.208C32.5669 25.752 32.8901 26.312 33.1104 26.9521C33.2446 27.3521 33.0713 27.6802 32.6064 27.8799Z'

// Reuse the kernel's own boot indicator during the document swap. These
// styles disappear with it, even on errors. No overlay or readiness timer.
export function particleBootCss() {
  const mask = encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 50 50"><path fill-rule="evenodd" d="${OFFICIAL_WHALE_PATH}"/></svg>`)
  return `
    #root > [data-dsh-boot]:has([data-dsh-boot-spinner]) {
      color-scheme: light dark;
      color: light-dark(#142a40, #ecf6fc);
      background: radial-gradient(ellipse 46% 74% at 74% 45%, light-dark(#dceffc, #0b2539), transparent), light-dark(#f5f9fc, #040c16);
      font-family: "Segoe UI Variable Text", "Microsoft YaHei UI", "PingFang SC", sans-serif;
    }
    #root > [data-dsh-boot]:has([data-dsh-boot-spinner])::after {
      content: "";
      pointer-events: none;
      position: absolute;
      left: 74%;
      top: 48%;
      transform: translate(-50%, -50%);
      width: min(36vw, 56vh, 540px);
      aspect-ratio: 1;
      background: radial-gradient(light-dark(#1466ad, #77dbed) 25%, transparent 33%) 0 0 / 5px 5px;
      opacity: .68;
      mask: url("data:image/svg+xml,${mask}") center / contain no-repeat;
    }
    #root > [data-dsh-boot] > :has(> [data-dsh-boot-spinner]) {
      position: absolute;
      left: clamp(32px, 6.3vw, 124px);
      top: 50%;
      transform: translateY(-50%);
      display: grid;
      grid-template-columns: auto 1fr;
      gap: 22px 12px;
      align-items: center;
      justify-items: start;
      color: inherit;
      max-width: 40vw;
    }
    #root > [data-dsh-boot] > * > :has(+ [data-dsh-boot-spinner]) {
      grid-column: 1 / -1;
      font-size: clamp(24px, 2.6vw, 38px);
      letter-spacing: .04em;
      color: inherit;
    }
    #root > [data-dsh-boot] [data-dsh-boot-spinner] { color: light-dark(#1466ad, #77dbed); }
    #root > [data-dsh-boot] [data-dsh-boot-spinner] + * { color: inherit; font-size: 14px; }
  `
}

export function computeWhalePose(elapsed, width, height, reducedMotion = false) {
  if (reducedMotion) {
    return {
      centerX: width * 0.75,
      centerY: height * 0.42,
      heading: 0,
      tailPhase: 0,
      finPhase: 0,
      breathe: 1,
    }
  }

  const pathPhase = elapsed * 0.09
  return {
    centerX: width * (0.765 + Math.sin(pathPhase) * 0.035 + Math.sin(pathPhase * 0.47 + 1.2) * 0.008),
    centerY: height * (0.415 + Math.sin(pathPhase * 1.3 + 0.6) * 0.052 + Math.sin(elapsed * 0.31) * 0.008),
    heading: Math.cos(pathPhase) * 0.038 + Math.sin(elapsed * 0.2 + 0.4) * 0.007,
    tailPhase: elapsed * 1.65,
    finPhase: elapsed * 1.08,
    breathe: 1 + Math.sin(elapsed * 0.72) * 0.01,
  }
}

// Paint the shell first. Never queue more than one frame, even if the GPU
// or the runtime is busy. No animation promise is part of startup readiness.
export function mountParticleWhale(canvas) {
  if (!(canvas instanceof HTMLCanvasElement)) return () => {}
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const lifetime = new AbortController()
  const { signal } = lifetime
  let worker, frame, timer, started, sentAt
  let activeUntil = 0
  let pointer = null
  const ripples = []

  function stop() {
    cancelAnimationFrame(frame)
    clearTimeout(timer)
    if (worker) {
      worker.onmessage = worker.onerror = worker.onmessageerror = null
      worker.terminate()
    }
    worker = frame = timer = undefined
    pointer = null
    ripples.length = 0
  }

  function fallback(event) {
    event?.preventDefault()
    stop()
    lifetime.abort()
    delete canvas.dataset.painted
  }

  function draw() {
    if (launchHidden() || reduced.matches || signal.aborted) return stop()
    const { width, height, left, top } = canvas.parentElement.getBoundingClientRect()
    const offset = canvas.offsetLeft
    if (!width || !height) return stop()
    sentAt = performance.now()
    // Only allocate the part of the scene that contains the whale.
    const ratio = Math.min(devicePixelRatio, 1.75, Math.sqrt(1_050_000 / ((width - offset) * height)))
    worker.postMessage({
      width, height, left, top, ratio, offset, pointer, ripples,
      light: getComputedStyle(document.documentElement).colorScheme === 'light',
      elapsed: (sentAt - started) / 1000,
    })
    ripples.length = 0
  }

  function start() {
    timer = undefined
    if (launchHidden() || reduced.matches || signal.aborted) return
    try {
      const output = canvas.getContext('bitmaprenderer')
      if (!output || typeof OffscreenCanvas !== 'function') return fallback()
      const renderer = new Worker(new URL('./whale-renderer.mjs', import.meta.url), { type: 'module' })
      worker = renderer
      renderer.onerror = renderer.onmessageerror = fallback
      renderer.onmessage = ({ data: bitmap }) => {
        if (worker !== renderer) return bitmap.close()
        try {
          if (canvas.width !== bitmap.width) canvas.width = bitmap.width
          if (canvas.height !== bitmap.height) canvas.height = bitmap.height
          output.transferFromImageBitmap(bitmap)
        } catch {
          bitmap.close()
          return fallback()
        }
        if (!canvas.dataset.painted) canvas.dataset.painted = 'true'
        const interval = sentAt < activeUntil ? 1000 / 30 : 1000 / 15
        timer = setTimeout(draw, Math.max(0, sentAt + interval - performance.now()))
      }
      started = performance.now()
      activeUntil = started + 1000
      draw()
    } catch {
      fallback()
    }
  }

  function sync() {
    if (launchHidden() || reduced.matches) {
      stop()
      delete canvas.dataset.painted
    } else if (!worker && frame === undefined && timer === undefined) {
      frame = requestAnimationFrame(() => {
        frame = undefined
        timer = setTimeout(start, 0)
      })
    }
  }

  canvas.addEventListener('contextlost', fallback, { signal })
  window.addEventListener('pointermove', event => {
    if (!worker) return
    pointer = { x: event.clientX, y: event.clientY }
    activeUntil = performance.now() + 600
  }, { signal, passive: true })
  window.addEventListener('pointerout', event => {
    if (!event.relatedTarget) pointer = null
  }, { signal })
  window.addEventListener('pointerdown', event => {
    if (!worker) return
    activeUntil = performance.now() + 1200
    ripples.push({ x: event.clientX, y: event.clientY })
    if (ripples.length > 6) ripples.shift()
  }, { signal, passive: true })
  window.addEventListener('resize', sync, { signal })
  document.addEventListener('visibilitychange', sync, { signal })
  document.addEventListener('dsh-launch-visibility', sync, { signal })
  reduced.addEventListener('change', sync, { signal })
  sync()
  return () => {
    lifetime.abort()
    stop()
  }
}
