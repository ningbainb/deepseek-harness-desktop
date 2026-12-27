import { describe, expect, it, vi } from 'vitest'
import React from 'react'
import { afterEach } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { SafePluginBoundary } from '../src/client/SafePluginBoundary.tsx'

function CrashingComponent(): React.ReactElement {
  throw new Error('Boom in community plugin')
}

function HealthyComponent(): React.ReactElement {
  return <div>Healthy Content</div>
}

describe('SafePluginBoundary', () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks() })

  it('contains a synchronous slot error and lets the user retry just that panel', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const privateError = new Error('sensitive plugin error body')
    const reporter = vi.fn(() => { throw privateError })
    let broken = true
    const slot = () => {
      if (broken) throw privateError
      return <HealthyComponent />
    }
    render(<SafePluginBoundary pluginName="one" retryLabel="Retry panel" fallback={<p>Unavailable</p>} onError={reporter}>
      {slot}
    </SafePluginBoundary>)
    expect(screen.getByText('Unavailable')).toBeTruthy()
    expect(reporter).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalled()
    expect(warn.mock.calls.flat().map(String).join(' ')).not.toContain(privateError.message)
    expect(document.body.textContent).not.toContain(privateError.message)
    broken = false
    fireEvent.click(screen.getByRole('button', { name: 'Retry panel' }))
    expect(screen.getByText('Healthy Content')).toBeTruthy()
  })

  it('survives a failing fallback and a rejected reporter, then resets on plugin change', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const report = vi.fn(async () => { throw new Error('secondary') })
    const ui = render(<SafePluginBoundary pluginName="one" retryLabel="Retry" onError={report}
      fallback={() => <CrashingComponent />}><CrashingComponent /></SafePluginBoundary>)
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
    expect(report).toHaveBeenCalledOnce()
    await Promise.resolve()
    ui.rerender(<SafePluginBoundary pluginName="two"><HealthyComponent /></SafePluginBoundary>)
    expect(screen.getByText('Healthy Content')).toBeTruthy()
  })

  it('renders children when no error occurs', () => {
    render(
      <SafePluginBoundary pluginName="healthy-plugin">
        <HealthyComponent />
      </SafePluginBoundary>,
    )
    expect(screen.getByText('Healthy Content')).toBeDefined()
  })

  it('safely catches error and renders fallback without throwing', () => {
    const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    render(
      <SafePluginBoundary
        pluginName="broken-plugin"
        fallback={<div>Fallback UI</div>}
      >
        <CrashingComponent />
      </SafePluginBoundary>,
    )
    expect(screen.getByText('Fallback UI')).toBeDefined()
    consoleSpy.mockRestore()
  })

  it('safely catches error and renders null if no fallback provided', () => {
    const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { container } = render(
      <SafePluginBoundary pluginName="silent-broken-plugin">
        <CrashingComponent />
      </SafePluginBoundary>,
    )
    expect(container.firstChild).toBeNull()
    consoleSpy.mockRestore()
  })
})
