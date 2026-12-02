const { ipcRenderer } = require('electron')

if (process.isMainFrame && location.protocol === 'file:') {
  ipcRenderer.once('desktop:screenshot-overlay-preview', (_event, { requestId, bytes, locale, imageSize, canHideMain = true }) => {
    const screen = document.querySelector('#screenshot-preview')
    const selection = document.querySelector('#screenshot-selection')
    const sizeBadge = document.querySelector('#screenshot-size-badge')
    const crosshairX = document.querySelector('#screenshot-crosshair-x')
    const crosshairY = document.querySelector('#screenshot-crosshair-y')
    const hud = document.querySelector('#screenshot-hud')
    const fullscreenButton = document.querySelector('#screenshot-fullscreen')
    const hideMainButton = document.querySelector('#screenshot-hide-main')
    const cancelButton = document.querySelector('#screenshot-cancel')
    const zh = String(locale || 'zh-CN').toLowerCase().startsWith('zh')

    document.documentElement.lang = zh ? 'zh-CN' : 'en'
    document.title = zh ? '框选截图' : 'Select screenshot area'
    document.querySelector('#screenshot-instructions').textContent = zh
      ? '拖动框选区域 · 右键取消'
      : 'Drag to select · Right-click to cancel'
    fullscreenButton.textContent = zh ? '截取全屏 (Enter)' : 'Full screen (Enter)'
    hideMainButton.textContent = zh ? '隐藏主窗重截' : 'Hide DSH & capture'
    hideMainButton.hidden = !canHideMain
    cancelButton.textContent = zh ? '取消 (Esc)' : 'Cancel (Esc)'

    const imageUrl = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }))
    screen.src = imageUrl
    window.addEventListener('pagehide', () => URL.revokeObjectURL(imageUrl), { once: true })

    let drag
    let completed = false

    const cancel = () => {
      if (completed) return
      completed = true
      ipcRenderer.send('desktop:screenshot-overlay-cancel', requestId)
    }

    const finishRect = (rect) => {
      if (completed) return
      completed = true
      ipcRenderer.send('desktop:screenshot-overlay-finish', requestId, rect)
    }

    const hideMainAndRecapture = () => {
      if (completed || hideMainButton.hidden) return
      completed = true
      ipcRenderer.send('desktop:screenshot-overlay-hide-main', requestId)
    }

    fullscreenButton.addEventListener('click', event => {
      if (event.isTrusted) finishRect({ left: 0, top: 0, right: 1, bottom: 1 })
    })
    hideMainButton.addEventListener('click', event => {
      if (event.isTrusted) hideMainAndRecapture()
    })
    cancelButton.addEventListener('click', event => {
      if (event.isTrusted) cancel()
    })

    window.addEventListener('keydown', event => {
      if (!event.isTrusted) return
      if (event.key === 'Escape') {
        event.preventDefault()
        cancel()
      } else if (!drag && (event.key === 'Enter' || event.key === 'f' || event.key === 'F')) {
        event.preventDefault()
        finishRect({ left: 0, top: 0, right: 1, bottom: 1 })
      }
    })
    window.addEventListener('contextmenu', event => {
      event.preventDefault()
      if (event.isTrusted) cancel()
    })

    const point = event => ({
      x: Math.max(0, Math.min(innerWidth, event.clientX)),
      y: Math.max(0, Math.min(innerHeight, event.clientY)),
    })

    const hideCrosshair = () => {
      crosshairX.hidden = true
      crosshairY.hidden = true
    }

    const updateCrosshair = (event) => {
      if (drag || completed || (event.target instanceof Element && event.target.closest('#screenshot-hud'))) {
        hideCrosshair()
        return
      }
      const { x, y } = point(event)
      crosshairX.style.top = y + 'px'
      crosshairY.style.left = x + 'px'
      crosshairX.hidden = false
      crosshairY.hidden = false
    }

    const redraw = ({ x, y }) => {
      const left = Math.min(drag.x, x)
      const top = Math.min(drag.y, y)
      const width = Math.abs(drag.x - x)
      const height = Math.abs(drag.y - y)
      selection.style.left = left + 'px'
      selection.style.top = top + 'px'
      selection.style.width = width + 'px'
      selection.style.height = height + 'px'

      const scaleW = imageSize?.width ? imageSize.width / Math.max(1, innerWidth) : (window.devicePixelRatio || 1)
      const scaleH = imageSize?.height ? imageSize.height / Math.max(1, innerHeight) : (window.devicePixelRatio || 1)
      const pxW = Math.max(1, Math.round(width * scaleW))
      const pxH = Math.max(1, Math.round(height * scaleH))
      sizeBadge.textContent = `${pxW} × ${pxH} px`
      sizeBadge.hidden = width < 4 && height < 4
      if (!sizeBadge.hidden) {
        const badgeHeight = 24
        const badgeWidth = sizeBadge.offsetWidth || 96
        const badgeLeft = Math.max(8, Math.min(innerWidth - badgeWidth - 8, left))
        const badgeTop = top >= badgeHeight + 10 ? top - badgeHeight - 6 : Math.min(innerHeight - badgeHeight - 8, top + 8)
        sizeBadge.style.left = badgeLeft + 'px'
        sizeBadge.style.top = badgeTop + 'px'
      }
    }

    const reset = () => {
      drag = undefined
      selection.hidden = true
      sizeBadge.hidden = true
      document.body.classList.remove('selecting')
    }

    hud?.addEventListener('pointerenter', hideCrosshair)
    document.addEventListener('pointerleave', hideCrosshair)

    document.addEventListener('pointerdown', event => {
      if (!event.isTrusted || event.button !== 0 || completed || drag) return
      if (event.target instanceof Element && event.target.closest('#screenshot-hud')) return
      drag = { ...point(event), pointerId: event.pointerId }
      document.body.setPointerCapture(event.pointerId)
      hideCrosshair()
      selection.hidden = false
      document.body.classList.add('selecting')
      redraw(drag)
      event.preventDefault()
    })
    document.addEventListener('pointermove', event => {
      if (!event.isTrusted) return
      if (drag?.pointerId === event.pointerId) redraw(point(event))
      else updateCrosshair(event)
    })
    document.addEventListener('pointerup', event => {
      if (!event.isTrusted || drag?.pointerId !== event.pointerId) return
      const { x, y } = point(event)
      if (Math.abs(x - drag.x) >= 3 && Math.abs(y - drag.y) >= 3) {
        finishRect({
          left: drag.x / innerWidth,
          top: drag.y / innerHeight,
          right: x / innerWidth,
          bottom: y / innerHeight,
        })
      }
      reset()
    })
    document.addEventListener('pointercancel', event => {
      if (event.isTrusted && drag?.pointerId === event.pointerId) reset()
    })
    screen.decode().then(() => ipcRenderer.send('desktop:screenshot-overlay-ready', requestId), cancel)
  })
}
