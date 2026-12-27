import { Component, type ErrorInfo, type ReactNode } from 'react'
import { notifyObserver } from './optional-observer.ts'

export interface SafePluginBoundaryProps {
  children?: ReactNode | (() => ReactNode)
  pluginName?: string
  retryLabel?: string
  fallback?: ReactNode | ((error: Error) => ReactNode)
  onError?: (error: Error, info: ErrorInfo) => void
}

export interface SafePluginBoundaryState {
  hasError: boolean
  error?: Error
  pluginName?: string
}

// Executing a slot in the parent's JSX evaluates it before React enters the
// boundary. Keep a stable component type so healthy forms retain their state.
function PluginContent({ render }: { render: () => ReactNode }) {
  return render()
}

export function SettingsPanel({ id, t, children }: {
  id: string
  t: (key: 'panelFailed' | 'retryPanel') => string
  children: SafePluginBoundaryProps['children']
}) {
  return <SafePluginBoundary pluginName={id} retryLabel={t('retryPanel')} fallback={<p role="alert">{t('panelFailed')}</p>}>
    {children}
  </SafePluginBoundary>
}

/**
 * Isolates third-party / community plugin components in an ErrorBoundary.
 * If a plugin crashes or throws an exception during render or lifecycle,
 * the error is safely caught and contained without breaking the main app
 * (leaving the sidebar, input bar, and buttons fully interactive).
 */
export class SafePluginBoundary extends Component<SafePluginBoundaryProps, SafePluginBoundaryState> {
  override state: SafePluginBoundaryState = { hasError: false }

  static getDerivedStateFromProps({ pluginName }: SafePluginBoundaryProps, state: SafePluginBoundaryState) {
    return pluginName === state.pluginName ? null : { pluginName, hasError: false, error: undefined }
  }

  static getDerivedStateFromError(error: Error): SafePluginBoundaryState {
    return { hasError: true, error }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.warn('[plugin-boundary] Panel failed to render')
    const { onError } = this.props
    if (onError) notifyObserver(() => onError(error, info))
  }

  override render(): ReactNode {
    const { children, fallback, retryLabel } = this.props
    if (!this.state.hasError) return typeof children === 'function' ? <PluginContent render={children} /> : children
    if (fallback == null && !retryLabel) return null
    return <>
      {fallback != null && <SafePluginBoundary>
        {typeof fallback === 'function' ? () => fallback(this.state.error ?? new Error('Unknown plugin error')) : fallback}
      </SafePluginBoundary>}
      {retryLabel && <button type="button" onClick={() => this.setState({ hasError: false, error: undefined })}>
        {retryLabel}
      </button>}
    </>
  }
}
