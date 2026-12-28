#!/usr/bin/env node
/**
 * Engine-level geolocation override daemon for WSL CDP Chrome (9333 / 19333).
 * Uses Node 22 built-in WebSocket and avoids Runtime.enable / Debugger.enable
 * so pages see native Blink navigator.geolocation values with zero JS patching.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const DEFAULT_CONFIG = {
  name: 'Millennium Tower Residences',
  address: '30 West Street, New York, NY 10004',
  latitude: 40.70615,
  longitude: -74.01687,
  altitude: 12,
  jitterMeters: 15,
  accuracyMin: 60,
  accuracyMax: 140,
}

const CONFIG_PATH = path.join(os.homedir(), '.config', 'claude-zh-gps.json')
const PID_PATH = '/tmp/wsl-gps-guard.pid'
const STATE_PATH = '/tmp/wsl-gps-guard.state.json'
const CANDIDATE_PORTS = [9333, 19333]
const POLL_MS = 2000
const DRIFT_MIN_MS = 90_000
const DRIFT_MAX_MS = 240_000
const METERS_PER_LAT = 111_320

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max)
}

function gaussianRandom() {
  // Box-Muller sample with safe lower bound to avoid log(0).
  const u1 = Math.max(1e-7, Math.random())
  const u2 = Math.random()
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2)
}

function metersToLatLon(baseLat, baseLon, dxMeters, dyMeters) {
  const metersPerLon = Math.max(1, METERS_PER_LAT * Math.cos((baseLat * Math.PI) / 180))
  return {
    latitude: Number((baseLat + dyMeters / METERS_PER_LAT).toFixed(6)),
    longitude: Number((baseLon + dxMeters / metersPerLon).toFixed(6)),
  }
}

function offsetMetersFromBase(baseLat, baseLon, lat, lon) {
  const metersPerLon = Math.max(1, METERS_PER_LAT * Math.cos((baseLat * Math.PI) / 180))
  return {
    dx: (lon - baseLon) * metersPerLon,
    dy: (lat - baseLat) * METERS_PER_LAT,
  }
}

function readConfig() {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8').replace(/^\uFEFF/, ''))
      return {
        ...DEFAULT_CONFIG,
        ...parsed,
      }
    }
  } catch {
    // Fall back to defaults when config is unreadable.
  }
  try {
    fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true })
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(DEFAULT_CONFIG, null, 2) + '\n', 'utf8')
  } catch {
    // ignore
  }
  return { ...DEFAULT_CONFIG }
}

function jitterCoordinate(cfg) {
  const baseLat = Number(cfg.latitude)
  const baseLon = Number(cfg.longitude)
  const jitterM = Math.max(0, Number(cfg.jitterMeters) || 0)
  const accMin = Math.max(10, Number(cfg.accuracyMin) || 60)
  const accMax = Math.max(accMin, Number(cfg.accuracyMax) || 140)

  // Cluster near the residence (truncated Gaussian) rather than a uniform outer ring.
  const sigma = jitterM / 2.2
  let dx = sigma > 0 ? gaussianRandom() * sigma : 0
  let dy = sigma > 0 ? gaussianRandom() * sigma : 0
  const dist = Math.hypot(dx, dy)
  if (jitterM > 0 && dist > jitterM) {
    const scale = jitterM / dist
    dx *= scale
    dy *= scale
  }
  const { latitude, longitude } = metersToLatLon(baseLat, baseLon, dx, dy)
  const accCenter = accMin + (accMax - accMin) * 0.45
  const accSigma = Math.max(4, (accMax - accMin) * 0.22)
  const accuracy = Math.round(clamp(accCenter + gaussianRandom() * accSigma, accMin, accMax))
  return {
    name: String(cfg.name || DEFAULT_CONFIG.name),
    address: String(cfg.address || DEFAULT_CONFIG.address),
    baseLatitude: baseLat,
    baseLongitude: baseLon,
    jitterMeters: jitterM,
    accuracyMin: accMin,
    accuracyMax: accMax,
    latitude,
    longitude,
    altitude: Number(cfg.altitude ?? DEFAULT_CONFIG.altitude),
    accuracy,
  }
}

function stepResidentialDrift(geo) {
  if (geo.jitterMeters <= 0 && geo.accuracyMax <= geo.accuracyMin) return false
  const { dx, dy } = offsetMetersFromBase(geo.baseLatitude, geo.baseLongitude, geo.latitude, geo.longitude)
  // Mean-reverting Ornstein-Uhlenbeck step: tiny Wi-Fi fluctuation that always drifts back toward home.
  const pull = 0.22
  const stepSigma = Math.min(3.5, Math.max(0.8, geo.jitterMeters * 0.2))
  let nextDx = geo.jitterMeters > 0 ? dx * (1 - pull) + gaussianRandom() * stepSigma : 0
  let nextDy = geo.jitterMeters > 0 ? dy * (1 - pull) + gaussianRandom() * stepSigma : 0
  const dist = Math.hypot(nextDx, nextDy)
  if (geo.jitterMeters > 0 && dist > geo.jitterMeters) {
    const scale = geo.jitterMeters / dist
    nextDx *= scale
    nextDy *= scale
  }
  const nextPos = metersToLatLon(geo.baseLatitude, geo.baseLongitude, nextDx, nextDy)
  const accMid = geo.accuracyMin + (geo.accuracyMax - geo.accuracyMin) * 0.45
  const nextAcc = Math.round(
    clamp(
      geo.accuracy + (accMid - geo.accuracy) * 0.18 + gaussianRandom() * Math.max(2, (geo.accuracyMax - geo.accuracyMin) * 0.08),
      geo.accuracyMin,
      geo.accuracyMax,
    ),
  )
  const changed = nextPos.latitude !== geo.latitude || nextPos.longitude !== geo.longitude || nextAcc !== geo.accuracy
  geo.latitude = nextPos.latitude
  geo.longitude = nextPos.longitude
  geo.accuracy = nextAcc
  return changed
}

function writeState(extra = {}) {
  try {
    const payload = {
      running: true,
      pid: process.pid,
      port: activePort,
      attachedPages: pageSessions.size,
      name: currentGeo.name,
      address: currentGeo.address,
      latitude: currentGeo.latitude,
      longitude: currentGeo.longitude,
      accuracy: currentGeo.accuracy,
      updatedAt: new Date().toISOString(),
      ...extra,
    }
    fs.writeFileSync(STATE_PATH + '.tmp', JSON.stringify(payload), 'utf8')
    fs.renameSync(STATE_PATH + '.tmp', STATE_PATH)
  } catch {
    // ignore
  }
}

function loadSessionGeo() {
  const fromEnvLat = Number(process.env.GPS_LAT)
  const fromEnvLon = Number(process.env.GPS_LON)
  const fromEnvAcc = Number(process.env.GPS_ACC)
  const cfg = readConfig()
  const baseLat = Number(cfg.latitude)
  const baseLon = Number(cfg.longitude)
  const jitterM = Math.max(0, Number(cfg.jitterMeters) || 0)
  const accMin = Math.max(10, Number(cfg.accuracyMin) || 60)
  const accMax = Math.max(accMin, Number(cfg.accuracyMax) || 140)
  if (Number.isFinite(fromEnvLat) && Number.isFinite(fromEnvLon) && Number.isFinite(fromEnvAcc) && fromEnvAcc > 0) {
    return {
      name: String(cfg.name || DEFAULT_CONFIG.name),
      address: String(cfg.address || DEFAULT_CONFIG.address),
      baseLatitude: Number.isFinite(baseLat) ? baseLat : fromEnvLat,
      baseLongitude: Number.isFinite(baseLon) ? baseLon : fromEnvLon,
      jitterMeters: jitterM,
      accuracyMin: accMin,
      accuracyMax: accMax,
      latitude: fromEnvLat,
      longitude: fromEnvLon,
      altitude: Number(cfg.altitude ?? DEFAULT_CONFIG.altitude),
      accuracy: clamp(Math.round(fromEnvAcc), accMin, accMax),
    }
  }
  return jitterCoordinate(cfg)
}

const currentGeo = loadSessionGeo()
let activePort = null
let activeWs = null
let nextCmdId = 1
let shuttingDown = false
let reconnectTimer = null
let driftTimer = null
const pageSessions = new Set()
const pending = new Map()

function sendCdp(ws, method, params = {}, sessionId = undefined) {
  return new Promise((resolve) => {
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      resolve(null)
      return
    }
    const id = nextCmdId++
    const msg = { id, method, params }
    if (sessionId) msg.sessionId = sessionId
    const timer = setTimeout(() => {
      pending.delete(id)
      resolve(null)
    }, 3000)
    pending.set(id, { resolve, timer })
    try {
      ws.send(JSON.stringify(msg))
    } catch {
      clearTimeout(timer)
      pending.delete(id)
      resolve(null)
    }
  })
}

async function applyOverrideToSession(ws, sessionId) {
  if (!sessionId) return
  pageSessions.add(sessionId)
  await sendCdp(
    ws,
    'Emulation.setGeolocationOverride',
    {
      latitude: currentGeo.latitude,
      longitude: currentGeo.longitude,
      accuracy: currentGeo.accuracy,
    },
    sessionId,
  )
  writeState()
}

async function fetchCdpEndpoint() {
  for (const port of CANDIDATE_PORTS) {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 900)
      const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: controller.signal })
      clearTimeout(timer)
      if (!res.ok) continue
      const data = await res.json()
      if (data && typeof data.webSocketDebuggerUrl === 'string' && data.webSocketDebuggerUrl.startsWith('ws://')) {
        return { port, wsUrl: data.webSocketDebuggerUrl }
      }
    } catch {
      // ignore unreachable port
    }
  }
  return null
}

function disconnectWs() {
  if (activeWs) {
    try {
      activeWs.close()
    } catch {
      // ignore
    }
    activeWs = null
  }
  activePort = null
  pageSessions.clear()
  for (const entry of pending.values()) {
    clearTimeout(entry.timer)
    entry.resolve(null)
  }
  pending.clear()
  writeState()
}

function scheduleDrift() {
  if (shuttingDown || driftTimer) return
  const delayMs = Math.round(DRIFT_MIN_MS + Math.random() * (DRIFT_MAX_MS - DRIFT_MIN_MS))
  driftTimer = setTimeout(() => {
    driftTimer = null
    if (shuttingDown) return
    const changed = stepResidentialDrift(currentGeo)
    if (changed) {
      writeState()
      if (activeWs && activeWs.readyState === WebSocket.OPEN) {
        for (const sessionId of Array.from(pageSessions)) {
          // Omit altitude/speed/heading so Blink reports null, matching real desktop Wi-Fi geolocation.
          void sendCdp(
            activeWs,
            'Emulation.setGeolocationOverride',
            {
              latitude: currentGeo.latitude,
              longitude: currentGeo.longitude,
              accuracy: currentGeo.accuracy,
            },
            sessionId,
          )
        }
      }
    }
    scheduleDrift()
  }, delayMs)
}

function schedulePoll() {
  if (shuttingDown || reconnectTimer) return
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    void tick()
  }, POLL_MS)
}

async function attachToBrowser(endpoint) {
  activePort = endpoint.port
  const ws = new WebSocket(endpoint.wsUrl)
  activeWs = ws

  ws.addEventListener('message', (event) => {
    let msg
    try {
      msg = JSON.parse(String(event.data))
    } catch {
      return
    }
    if (msg.id && pending.has(msg.id)) {
      const entry = pending.get(msg.id)
      pending.delete(msg.id)
      clearTimeout(entry.timer)
      entry.resolve(msg.result ?? null)
      return
    }
    if (msg.method === 'Target.attachedToTarget') {
      const { sessionId, targetInfo } = msg.params || {}
      if (sessionId && targetInfo?.type === 'page') {
        void applyOverrideToSession(ws, sessionId)
      }
    } else if (msg.method === 'Target.detachedFromTarget') {
      const { sessionId } = msg.params || {}
      if (sessionId && pageSessions.delete(sessionId)) {
        writeState()
      }
    }
  })

  ws.addEventListener('open', async () => {
    if (shuttingDown || activeWs !== ws) return
    await sendCdp(ws, 'Browser.grantPermissions', { permissions: ['geolocation'] })
    await sendCdp(ws, 'Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
    })
    const targetsRes = await sendCdp(ws, 'Target.getTargets')
    const targets = Array.isArray(targetsRes?.targetInfos) ? targetsRes.targetInfos : []
    for (const t of targets) {
      if (t?.type !== 'page' || !t.targetId) continue
      const attachRes = await sendCdp(ws, 'Target.attachToTarget', { targetId: t.targetId, flatten: true })
      if (attachRes?.sessionId) {
        await applyOverrideToSession(ws, attachRes.sessionId)
      }
    }
    writeState()
  })

  ws.addEventListener('close', () => {
    if (activeWs === ws) {
      disconnectWs()
      schedulePoll()
    }
  })

  ws.addEventListener('error', () => {
    if (activeWs === ws) {
      disconnectWs()
      schedulePoll()
    }
  })
}

async function tick() {
  if (shuttingDown) return
  if (activeWs && (activeWs.readyState === WebSocket.OPEN || activeWs.readyState === WebSocket.CONNECTING)) {
    schedulePoll()
    return
  }
  const endpoint = await fetchCdpEndpoint()
  if (endpoint) {
    await attachToBrowser(endpoint)
  } else {
    writeState({ port: null, attachedPages: 0 })
  }
  schedulePoll()
}

async function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  if (reconnectTimer) {
    clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
  if (driftTimer) {
    clearTimeout(driftTimer)
    driftTimer = null
  }
  if (activeWs && activeWs.readyState === WebSocket.OPEN) {
    for (const sessionId of Array.from(pageSessions)) {
      await sendCdp(activeWs, 'Emulation.clearGeolocationOverride', {}, sessionId)
    }
    await sendCdp(activeWs, 'Browser.resetPermissions', {})
  }
  disconnectWs()
  writeState({ running: false, port: null, attachedPages: 0 })
  try {
    if (fs.existsSync(PID_PATH)) fs.unlinkSync(PID_PATH)
  } catch {
    // ignore
  }
  process.exit(0)
}

process.on('SIGTERM', () => {
  void shutdown()
})
process.on('SIGINT', () => {
  void shutdown()
})

try {
  fs.writeFileSync(PID_PATH, String(process.pid) + '\n', 'utf8')
} catch {
  // ignore
}
writeState()
scheduleDrift()
void tick()
