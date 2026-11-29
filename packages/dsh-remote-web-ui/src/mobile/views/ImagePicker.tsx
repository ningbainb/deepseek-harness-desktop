import { mobileLanguage } from '../locale.ts'
import { useEffect, useRef, useState } from 'react'
import { imageBytes, imageCount, isImageType, type MobileImage } from '../../mobile-images.ts'

const zh = { add: '添加图片', remove: '移除', limit: '支持 PNG、JPEG、WebP 和 GIF，最多 3 张，共 2 MiB。', failed: '无法读取图片。' }
const en: typeof zh = { add: 'Add images', remove: 'Remove', limit: 'Choose up to 3 PNG, JPEG, WebP or GIF images, 2 MiB in total.', failed: 'Could not read the image.' }

function encode(file: File): Promise<MobileImage> {
  const mediaType = file.type
  if (!isImageType(mediaType)) throw new Error('type')
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('read'))
    reader.onload = () => {
      const url = reader.result
      if (typeof url !== 'string' || !url.includes(',')) { reject(new Error('read')); return }
      resolve({ type: 'image', mediaType, name: file.name.slice(-255), data: url.slice(url.indexOf(',') + 1) })
    }
    reader.readAsDataURL(file)
  })
}

export function ImagePicker({ images, disabled, change, loading }: {
  images: readonly MobileImage[]; disabled: boolean; change(value: MobileImage[]): void; loading(value: boolean): void
}) {
  const t = mobileLanguage() === 'en' ? en : zh
  const input = useRef<HTMLInputElement>(null)
  const mounted = useRef(true)
  const [error, setError] = useState('')
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  async function select(files: File[]) {
    if (!files.length) return
    const bytes = images.reduce((n, image) => n + Math.floor(image.data.length * 3 / 4)
      - (image.data.endsWith('==') ? 2 : image.data.endsWith('=') ? 1 : 0), 0)
    if (images.length + files.length > imageCount || files.some(file => !isImageType(file.type) || !file.size)
      || files.reduce((n, file) => n + file.size, bytes) > imageBytes) { setError(t.limit); return }
    loading(true)
    setError('')
    try {
      const added = await Promise.all(files.map(encode))
      if (mounted.current) change([...images, ...added])
    } catch { if (mounted.current) setError(t.failed) }
    finally { if (mounted.current) loading(false) }
  }
  return <>
    <button type="button" className="chat-image-picker" disabled={disabled} title={t.limit} aria-label={t.add}
      onClick={() => input.current?.click()}>+</button>
    <input ref={input} hidden type="file" multiple accept="image/png,image/jpeg,image/webp,image/gif"
      onChange={event => { const files = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ''; void select(files) }} />
    {images.length > 0 && <div className="chat-attachments">{images.map((image, i) =>
      <button key={i} type="button" disabled={disabled} aria-label={`${t.remove} ${image.name}`} onClick={() => change(images.filter((_, n) => n !== i))}>{image.name} ×</button>)}</div>}
    {error && <small role="status">{error}</small>}
  </>
}
