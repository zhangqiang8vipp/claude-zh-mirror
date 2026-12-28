import { useEffect, useState, type ClipboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Crosshair, LoaderCircle, MapPin, RotateCcw, X } from 'lucide-react'
import { toast } from 'sonner'
import { detectGpsFromExitIp, saveGpsConfig, type GpsStatus } from '../lib/desktop'
import { Button } from './ui/Button'
import { DialogShell } from './ui/DialogShell'

const NY_DEFAULT = {
  name: 'Millennium Tower Residences',
  address: '30 West Street, New York, NY 10004',
  latitude: '40.70615',
  longitude: '-74.01687',
  altitude: '12',
  jitterMeters: '15',
  accuracyMin: '60',
  accuracyMax: '140',
}

interface GpsConfigDialogProps {
  open: boolean
  status: GpsStatus | null
  onClose: () => void
  onSaved: (next: GpsStatus) => void
}

/**
 * Modal editor for WSL ~/.config/claude-zh-gps.json.
 * Supports pasting Google Maps "lat, lon" pairs directly and auto-filling
 * city/coordinates from the WSL exit node without displaying the raw IP.
 */
export function GpsConfigDialog({ open, status, onClose, onSaved }: GpsConfigDialogProps) {
  const [name, setName] = useState(NY_DEFAULT.name)
  const [address, setAddress] = useState(NY_DEFAULT.address)
  const [latitude, setLatitude] = useState(NY_DEFAULT.latitude)
  const [longitude, setLongitude] = useState(NY_DEFAULT.longitude)
  const [altitude, setAltitude] = useState(NY_DEFAULT.altitude)
  const [jitterMeters, setJitterMeters] = useState(NY_DEFAULT.jitterMeters)
  const [accuracyMin, setAccuracyMin] = useState(NY_DEFAULT.accuracyMin)
  const [accuracyMax, setAccuracyMax] = useState(NY_DEFAULT.accuracyMax)
  const [detecting, setDetecting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setName(status?.name || NY_DEFAULT.name)
    setAddress(status?.address || NY_DEFAULT.address)
    setLatitude(Number.isFinite(Number(status?.latitude)) ? String(status?.latitude) : NY_DEFAULT.latitude)
    setLongitude(Number.isFinite(Number(status?.longitude)) ? String(status?.longitude) : NY_DEFAULT.longitude)
    setAltitude(Number.isFinite(Number(status?.altitude)) ? String(status?.altitude) : NY_DEFAULT.altitude)
    setJitterMeters(Number.isFinite(Number(status?.jitterMeters)) ? String(status?.jitterMeters) : NY_DEFAULT.jitterMeters)
    setAccuracyMin(Number.isFinite(Number(status?.accuracyMin)) ? String(status?.accuracyMin) : NY_DEFAULT.accuracyMin)
    setAccuracyMax(Number.isFinite(Number(status?.accuracyMax)) ? String(status?.accuracyMax) : NY_DEFAULT.accuracyMax)
    setError(null)
  }, [open, status])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving) {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, saving, onClose])

  function handleCoordPaste(event: ClipboardEvent<HTMLInputElement>) {
    const raw = event.clipboardData.getData('text').trim()
    const match = raw.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/)
    if (!match) return
    event.preventDefault()
    setLatitude(match[1])
    setLongitude(match[2])
    setError(null)
    toast.success(`已自动拆分经纬度：${match[1]}, ${match[2]}`)
  }

  async function handleDetectIp() {
    if (detecting || saving) return
    setDetecting(true)
    setError(null)
    try {
      const geo = await detectGpsFromExitIp()
      setName(geo.name)
      setAddress(geo.address)
      setLatitude(String(geo.latitude))
      setLongitude(String(geo.longitude))
      toast.success(`已填充出口节点所在城市：${geo.city || geo.country}（可微调到附近住宅楼）`)
    } catch (err) {
      setError(err instanceof Error ? err.message : '按出口 IP 填充失败')
    } finally {
      setDetecting(false)
    }
  }

  function resetToNyDefault() {
    setName(NY_DEFAULT.name)
    setAddress(NY_DEFAULT.address)
    setLatitude(NY_DEFAULT.latitude)
    setLongitude(NY_DEFAULT.longitude)
    setAltitude(NY_DEFAULT.altitude)
    setJitterMeters(NY_DEFAULT.jitterMeters)
    setAccuracyMin(NY_DEFAULT.accuracyMin)
    setAccuracyMax(NY_DEFAULT.accuracyMax)
    setError(null)
  }

  async function handleSave() {
    if (saving || detecting) return
    setError(null)
    const lat = Number(latitude.trim())
    const lon = Number(longitude.trim())
    const alt = Number(altitude.trim())
    const jitter = Number(jitterMeters.trim())
    const accMin = Number(accuracyMin.trim())
    const accMax = Number(accuracyMax.trim())
    if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
      setError('纬度请输入 -90 到 90 之间的数字')
      return
    }
    if (!Number.isFinite(lon) || lon < -180 || lon > 180) {
      setError('经度请输入 -180 到 180 之间的数字')
      return
    }
    if (!Number.isFinite(alt) || alt < -500 || alt > 9000) {
      setError('海拔范围：-500 到 9000 米')
      return
    }
    if (!Number.isFinite(jitter) || jitter < 0 || jitter > 5000) {
      setError('抖动半径范围：0 到 5000 米')
      return
    }
    if (!Number.isFinite(accMin) || accMin < 10 || accMin > 5000 || !Number.isFinite(accMax) || accMax < accMin || accMax > 5000) {
      setError('精度区间须满足 10 ≤ 下限 ≤ 上限 ≤ 5000 米')
      return
    }

    setSaving(true)
    try {
      const next = await saveGpsConfig({
        name: name.trim(),
        address: address.trim(),
        latitude: lat,
        longitude: lon,
        altitude: alt,
        jitterMeters: jitter,
        accuracyMin: accMin,
        accuracyMax: accMax,
      })
      onSaved(next)
      toast.success(
        next.restarted
          ? `GPS 位置已保存并立即重启生效（${lat.toFixed(5)}, ${lon.toFixed(5)}）`
          : `GPS 位置已保存至 WSL（模拟保持关闭）`,
      )
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存 GPS 配置失败')
    } finally {
      setSaving(false)
    }
  }

  return createPortal(
    <DialogShell
      open={open}
      onClose={() => {
        if (!saving) onClose()
      }}
      className="settings-modal gps-config-modal"
      ariaLabel="GPS 位置配置"
      zIndex={120}
    >
      <div className="gps-modal-head">
        <div className="gps-modal-title-wrap">
          <span className="gps-modal-icon">
            <MapPin size={15} />
          </span>
          <div>
            <h3>GPS 位置配置</h3>
            <p>保存至 WSL ~/.config/claude-zh-gps.json</p>
          </div>
        </div>
        <button type="button" className="mini-icon-btn" aria-label="关闭" disabled={saving} onClick={onClose}>
          <X size={15} />
        </button>
      </div>

      <div className="gps-modal-toolbar">
        <span className="gps-modal-hint">支持在经纬度框直接粘贴 Google Maps 的「纬度, 经度」</span>
        <Button size="sm" variant="ghost" disabled={detecting || saving} onClick={() => void handleDetectIp()}>
          {detecting ? <LoaderCircle size={12} className="animate-spin" /> : <Crosshair size={12} />}
          <span>{detecting ? '探测中…' : '按出口 IP 填充'}</span>
        </Button>
      </div>

      {error && (
        <div className="gps-modal-error" role="alert">
          {error}
        </div>
      )}

      <div className="gps-modal-body">
        <label className="gps-field">
          <span>备注名称</span>
          <input
            type="text"
            value={name}
            maxLength={80}
            placeholder="例如：Millennium Tower Residences"
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className="gps-field">
          <span>住宅地址</span>
          <input
            type="text"
            value={address}
            maxLength={160}
            placeholder="例如：30 West Street, New York, NY 10004"
            onChange={(event) => setAddress(event.target.value)}
          />
        </label>

        <div className="gps-field-grid">
          <label className="gps-field">
            <span>纬度 (Latitude)</span>
            <input
              type="text"
              className="is-mono"
              value={latitude}
              placeholder="40.70615"
              onPaste={handleCoordPaste}
              onChange={(event) => setLatitude(event.target.value)}
            />
          </label>
          <label className="gps-field">
            <span>经度 (Longitude)</span>
            <input
              type="text"
              className="is-mono"
              value={longitude}
              placeholder="-74.01687"
              onPaste={handleCoordPaste}
              onChange={(event) => setLongitude(event.target.value)}
            />
          </label>
        </div>

        <div className="gps-field-grid">
          <label className="gps-field">
            <span>海拔 (m)</span>
            <input
              type="number"
              className="is-mono"
              value={altitude}
              min={-500}
              max={9000}
              onChange={(event) => setAltitude(event.target.value)}
            />
          </label>
          <label className="gps-field">
            <span>启动抖动半径 (m)</span>
            <input
              type="number"
              className="is-mono"
              value={jitterMeters}
              min={0}
              max={5000}
              onChange={(event) => setJitterMeters(event.target.value)}
            />
          </label>
        </div>

        <div className="gps-field-grid">
          <label className="gps-field">
            <span>精度下限 (m)</span>
            <input
              type="number"
              className="is-mono"
              value={accuracyMin}
              min={10}
              max={5000}
              onChange={(event) => setAccuracyMin(event.target.value)}
            />
          </label>
          <label className="gps-field">
            <span>精度上限 (m)</span>
            <input
              type="number"
              className="is-mono"
              value={accuracyMax}
              min={10}
              max={5000}
              onChange={(event) => setAccuracyMax(event.target.value)}
            />
          </label>
        </div>

        <p className="gps-modal-note">
          {status?.active
            ? '当前 GPS 模拟已开启：保存后会自动重启 geoclue 与调试浏览器守卫，立即生效。'
            : '当前 GPS 模拟已关闭：保存只更新配置文件，不会自动开启模拟服务。'}
        </p>
      </div>

      <div className="gps-modal-foot">
        <Button size="sm" variant="ghost" disabled={saving || detecting} onClick={resetToNyDefault}>
          <RotateCcw size={12} />
          <span>恢复 NY 默认</span>
        </Button>
        <div className="gps-modal-foot-right">
          <Button size="sm" variant="ghost" disabled={saving} onClick={onClose}>
            取消
          </Button>
          <Button size="sm" variant="primary" disabled={saving || detecting} onClick={() => void handleSave()}>
            {saving && <LoaderCircle size={12} className="animate-spin" />}
            <span>{status?.active ? '保存并生效' : '保存'}</span>
          </Button>
        </div>
      </div>
    </DialogShell>,
    document.body,
  )
}
