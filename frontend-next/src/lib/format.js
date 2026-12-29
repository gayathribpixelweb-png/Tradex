export const formatDecimal = (value, decimals = 8) => {
  if (value === null || value === undefined || value === '') return '—'
  const parts = String(value).split('.')
  const whole = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  if (!parts[1]) return whole
  return `${whole}.${parts[1].replace(/0+$/, '').padEnd(2, '0').slice(0, decimals)}`
}

export const formatMoney = (value, currency = 'USD') => {
  const num = Number(value)
  if (!Number.isFinite(num)) return '—'
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    maximumFractionDigits: 2,
  }).format(num)
}

export const formatDate = (value) => {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date)
}
