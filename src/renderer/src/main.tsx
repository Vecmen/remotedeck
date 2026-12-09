import { createRoot } from 'react-dom/client'
import { App } from './App'
import './styles.css'

const container = document.getElementById('root')
if (!container) throw new Error('Root element is missing from index.html')

/*
 * Deliberately not wrapped in StrictMode. Its development double-invoke mounts
 * and unmounts every effect twice, which would open two RFB sessions, two
 * remote shells and two probes per panel. The imperative libraries here
 * (noVNC, xterm.js) hold real sockets, so the second pass fights the first.
 */
createRoot(container).render(<App />)
