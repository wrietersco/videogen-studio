import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './index.css'
import { installAgentBridge } from './agentBridge'

installAgentBridge()

createRoot(document.getElementById('app')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
