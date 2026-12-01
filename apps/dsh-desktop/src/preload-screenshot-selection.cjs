const { ipcRenderer } = require('electron')

if (process.isMainFrame && location.protocol === 'file:') {
  ipcRenderer.once('desktop:screenshot-overlay-preview', (_event, { requestId, bytes, locale }) => {
    const screen = document.querySelector('#screenshot-preview')
    const selection = document.querySelector('#screenshot-selection')
    const cancelButton = document.querySelector('#screenshot-cancel')
    const zh = locale.toLowerCase().startsWith('zh')
    document.documentElement.lang = zh ? 'zh-CN' : 'en'
    document.title = zh ? '框选截图' : 'Select screenshot area'
    document.querySelector('#screenshot-instructions').textContent = zh ? '拖动框选截图区域' : 'Drag to select an area'
    cancelButton.textContent = zh ? '取消' : 'Cancel'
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
    cancelButton.addEventListener('click', event => {
      if (event.isTrusted) cancel()
    })
    window.addEventListener('keydown', event => {
      if (event.isTrusted && event.key === 'Escape') {
        event.preventDefault()
        cancel()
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
    const redraw = ({ x, y }) => {
      selection.style.left = Math.min(drag.x, x) + 'px'
      selection.style.top = Math.min(drag.y, y) + 'px'
      selection.style.width = Math.abs(drag.x - x) + 'px'
      selection.style.height = Math.abs(drag.y - y) + 'px'
    }
    const reset = () => {
      drag = undefined
      selection.hidden = true
      document.body.classList.remove('selecting')
    }
    document.addEventListener('pointerdown', event => {
      if (!event.isTrusted || event.button !== 0 || event.target === cancelButton || completed || drag) return
      drag = { ...point(event), pointerId: event.pointerId }
      document.body.setPointerCapture(event.pointerId)
      selection.hidden = false
      document.body.classList.add('selecting')
      redraw(drag)
      event.preventDefault()
    })
    document.addEventListener('pointermove', event => {
      if (event.isTrusted && drag?.pointerId === event.pointerId) redraw(point(event))
    })
    document.addEventListener('pointerup', event => {
      if (!event.isTrusted || drag?.pointerId !== event.pointerId) return
      const { x, y } = point(event)
      if (Math.abs(x - drag.x) >= 3 && Math.abs(y - drag.y) >= 3) {
        completed = true
        ipcRenderer.send('desktop:screenshot-overlay-finish', requestId, {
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
