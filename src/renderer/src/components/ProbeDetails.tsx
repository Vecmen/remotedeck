import { AlertTriangle, Camera, Monitor, RefreshCw, Server } from 'lucide-react'
import { Modal } from './Modal'
import { formatRelative } from '../lib/format'
import type { Connection, ProbeResult } from '@shared/types'

export function ProbeDetails({
  result,
  connection,
  onClose,
  onRefresh,
  onSelectDisplay,
  onOpenScreenshots
}: {
  result: ProbeResult
  connection: Connection
  onClose: () => void
  onRefresh: () => void
  onSelectDisplay: (displayId: string) => void
  onOpenScreenshots: () => void
}) {
  return (
    <Modal
      title={`What RemoteDeck found on ${connection.name}`}
      width="wide"
      icon={<Server size={15} />}
      onClose={onClose}
      footer={
        <>
          <span className="left" style={{ fontSize: 11, color: 'var(--text-faint)' }}>
            Probed {formatRelative(result.probedAt)}
          </span>
          <button className="btn" onClick={onOpenScreenshots}>
            <Camera size={14} /> Screenshots
          </button>
          <button className="btn" onClick={onRefresh}>
            <RefreshCw size={14} /> Probe again
          </button>
          <button className="btn primary" onClick={onClose}>
            Done
          </button>
        </>
      }
    >
      <div className="section">
        <h3>Host</h3>
        <dl className="kv">
          <dt>Operating system</dt>
          <dd>{result.osDescription || result.os}</dd>
          <dt>Hostname</dt>
          <dd>{result.hostname || '—'}</dd>
          <dt>Address</dt>
          <dd>{connection.host}</dd>
          <dt>xrandr</dt>
          <dd>{result.capabilities.xrandr ? 'available' : 'not installed'}</dd>
          <dt>TigerVNC CLI</dt>
          <dd>{result.capabilities.vncserverCli ? 'available' : 'not found'}</dd>
          <dt>Remote capture</dt>
          <dd>{result.capabilities.screenshotTool ?? 'no tool found'}</dd>
        </dl>
      </div>

      <div className="section">
        <h3>Displays</h3>
        {result.displays.length === 0 ? (
          <p style={{ color: 'var(--text-faint)' }}>No displays were detected.</p>
        ) : (
          <table className="probe-table">
            <thead>
              <tr>
                <th>Display</th>
                <th>Kind</th>
                <th>RFB port</th>
                <th>Size</th>
                <th>Session</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {result.displays.map((d) => (
                <tr key={d.id}>
                  <td>
                    <strong>{d.label}</strong>
                    <div style={{ fontSize: 11, color: 'var(--text-faint)' }}>{d.description}</div>
                  </td>
                  <td className="mono">{d.kind}</td>
                  <td className="mono">
                    {d.vncPort !== undefined ? (
                      d.vncPort
                    ) : (
                      <span className="badge warn">none</span>
                    )}
                  </td>
                  <td className="mono">
                    {d.width && d.height ? `${d.width}×${d.height}` : '—'}
                  </td>
                  <td className="mono">{d.sessionUser ?? '—'}</td>
                  <td>
                    <button
                      className="btn sm"
                      disabled={d.vncPort === undefined}
                      onClick={() => onSelectDisplay(d.id)}
                    >
                      <Monitor size={12} /> View
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {result.displays.some((d) => d.monitors.length > 0) ? (
        <div className="section">
          <h3>Monitors</h3>
          <table className="probe-table">
            <thead>
              <tr>
                <th>Display</th>
                <th>Connector</th>
                <th>Resolution</th>
                <th>Position</th>
                <th>Refresh</th>
                <th>Physical</th>
              </tr>
            </thead>
            <tbody>
              {result.displays.flatMap((d) =>
                d.monitors.map((m) => (
                  <tr key={`${d.id}:${m.name}`}>
                    <td className="mono">{d.id}</td>
                    <td>
                      {m.name}
                      {m.primary ? <span className="badge accent">primary</span> : null}
                    </td>
                    <td className="mono">
                      {m.width}
                      {'×'}
                      {m.height}
                    </td>
                    <td className="mono">
                      {m.x},{m.y}
                    </td>
                    <td className="mono">{m.refreshHz ? `${m.refreshHz} Hz` : '—'}</td>
                    <td className="mono">
                      {m.widthMm && m.heightMm ? `${m.widthMm}×${m.heightMm} mm` : '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      ) : null}

      <div className="section">
        <h3>RFB servers listening</h3>
        {result.vncServers.length === 0 ? (
          <p style={{ color: 'var(--text-faint)' }}>
            Nothing is listening on ports 5800–5999 on this host.
          </p>
        ) : (
          <table className="probe-table">
            <thead>
              <tr>
                <th>Port</th>
                <th>Display</th>
                <th>Process</th>
                <th>PID</th>
                <th>Reachability</th>
              </tr>
            </thead>
            <tbody>
              {result.vncServers.map((v) => (
                <tr key={v.port}>
                  <td className="mono">{v.port}</td>
                  <td className="mono">
                    {v.displayNumber !== undefined ? `:${v.displayNumber}` : '—'}
                  </td>
                  <td className="mono">{v.process ?? '—'}</td>
                  <td className="mono">{v.pid ?? '—'}</td>
                  <td>
                    {v.loopbackOnly ? (
                      <span className="badge ok" title="Only reachable through the SSH tunnel">
                        loopback only
                      </span>
                    ) : (
                      <span
                        className="badge warn"
                        title="Bound to a network interface — reachable without the tunnel"
                      >
                        network-exposed
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {result.vncServers.some((v) => !v.loopbackOnly) ? (
          <div className="notice warn" style={{ marginTop: 10 }}>
            <span className="ic">
              <AlertTriangle size={15} />
            </span>
            <span>
              At least one RFB server is bound to a network interface. RFB is unencrypted and its
              password scheme is weak, so anyone who can reach that port can attack it. Restart it
              with <code style={{ fontFamily: 'var(--mono)' }}>-localhost yes</code> and keep
              tunnelling over SSH.
            </span>
          </div>
        ) : null}
      </div>

      {result.warnings.length > 0 ? (
        <div className="section">
          <h3>Notes</h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {result.warnings.map((warning, i) => (
              <div className="notice warn" key={i}>
                <span className="ic">
                  <AlertTriangle size={15} />
                </span>
                <span>{warning}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </Modal>
  )
}
