import { AlertCircle, LoaderCircle } from 'lucide-react'

export function Spinner({ label = 'Loading' }) {
  return (
    <div className="spinner-wrap">
      <LoaderCircle className="spinner" size={20} />
      <span>{label}</span>
    </div>
  )
}

export function Skeleton({ rows = 4 }) {
  return (
    <div className="skeleton-list" aria-label="Loading">
      {Array.from({ length: rows }).map((_, index) => (
        <div className="skeleton" key={index} />
      ))}
    </div>
  )
}

export function ErrorState({ message = 'Unable to load data.' }) {
  return (
    <div className="error-state">
      <AlertCircle size={18} />
      <span>{message}</span>
    </div>
  )
}

export function EmptyState({ title = 'No data', detail }) {
  return (
    <div className="empty-state">
      <div className="empty-mark">TX</div>
      <strong>{title}</strong>
      {detail && <span>{detail}</span>}
    </div>
  )
}

export function StatusBadge({ status }) {
  const value = String(status || 'UNKNOWN').toUpperCase()
  const tone =
    ['ACTIVE', 'APPROVED', 'COMPLETED', 'FILLED', 'OPEN'].includes(value)
      ? 'positive'
      : ['PENDING', 'PENDING_APPROVAL', 'CONFIRMING', 'PARTIALLY_FILLED', 'PROCESSING', 'PENDING_VERIFICATION'].includes(value)
        ? 'warning'
        : ['REJECTED', 'FAILED', 'CANCELLED', 'BANNED', 'SUSPENDED', 'EXPIRED'].includes(value)
          ? 'negative'
          : 'neutral'
  return <span className={`status-badge ${tone}`}>{value.replaceAll('_', ' ')}</span>
}
