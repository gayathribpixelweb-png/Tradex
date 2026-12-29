export default function AuthLayout({ children }) {
  return (
    <div className="auth-shell">
      <div className="auth-brand">
        <div className="brand-mark"><span>TX</span></div>
        <strong>Trade<span>X</span></strong>
      </div>
      <div className="auth-grid">
        <aside className="auth-aside">
          <div className="auth-kicker">TRADEX / 01</div>
          <h1>Markets move.<br /><em>You move faster.</em></h1>
          <p>A precise digital asset workspace built for measured decisions and controlled execution.</p>
          <div className="auth-metric">
            <span>REAL-TIME LEDGER</span>
            <strong>Protected</strong>
          </div>
        </aside>
        <main className="auth-card">
          {children}
        </main>
      </div>
    </div>
  )
}
