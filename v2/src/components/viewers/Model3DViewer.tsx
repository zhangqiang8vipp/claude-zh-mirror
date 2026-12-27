import { Suspense, useEffect, useRef, useState } from 'react'
import { Canvas, useLoader } from '@react-three/fiber'
import { Center, OrbitControls } from '@react-three/drei'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js'
import { EXRLoader } from 'three/examples/jsm/loaders/EXRLoader.js'
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js'
import * as THREE from 'three'
import { LoaderCircle } from 'lucide-react'
import { Slider } from '../ui/Slider'
import { rawPreviewUrlOf } from '../../lib/reply-files'

function GltfMesh({ url }: { url: string }) {
  const gltf = useLoader(GLTFLoader, url)
  return (
    <Center>
      <primitive object={gltf.scene} />
    </Center>
  )
}

function ObjMesh({ url }: { url: string }) {
  const obj = useLoader(OBJLoader, url)
  return (
    <Center>
      <primitive object={obj} />
    </Center>
  )
}

function EnvMapViewer({ path }: { path: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [exposure, setExposure] = useState(1)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [dims, setDims] = useState<string>('')
  const texRef = useRef<THREE.DataTexture | null>(null)
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null)
  const sceneRef = useRef<{ scene: THREE.Scene; cam: THREE.OrthographicCamera } | null>(null)

  const url = rawPreviewUrlOf(path)
  const isExr = path.toLowerCase().endsWith('.exr')

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    let active = true
    setLoading(true)
    setError(null)

    const renderer = new THREE.WebGLRenderer({ canvas, antialias: false })
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = exposure
    rendererRef.current = renderer

    const scene = new THREE.Scene()
    const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
    sceneRef.current = { scene, cam }

    const loader = isExr ? new EXRLoader() : new RGBELoader()
    loader.load(
      url,
      (tex) => {
        if (!active) {
          tex.dispose()
          return
        }
        texRef.current = tex
        const w = tex.image?.width || 1024
        const h = tex.image?.height || 512
        setDims(`${w}×${h}`)
        renderer.setSize(Math.min(w, 1280), Math.min(h, Math.round((1280 * h) / Math.max(1, w))), false)
        const geo = new THREE.PlaneGeometry(2, 2)
        const mat = new THREE.MeshBasicMaterial({ map: tex })
        scene.add(new THREE.Mesh(geo, mat))
        renderer.render(scene, cam)
        setLoading(false)
      },
      undefined,
      (err) => {
        if (active) {
          setLoading(false)
          setError(err instanceof Error ? err.message : 'HDR/EXR 加载失败')
        }
      },
    )

    return () => {
      active = false
      texRef.current?.dispose()
      renderer.dispose()
      rendererRef.current = null
      sceneRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, isExr])

  useEffect(() => {
    const renderer = rendererRef.current
    const ctx = sceneRef.current
    if (!renderer || !ctx || !texRef.current) return
    renderer.toneMappingExposure = exposure
    renderer.render(ctx.scene, ctx.cam)
  }, [exposure])

  return (
    <div className="model-viewer-root">
      <div className="doc-engine-bar">
        <span className="reply-file-chip-meta">
          {isExr ? 'EXR' : 'HDR'} ACES 色调映射{dims ? ` · ${dims}` : ''}
        </span>
        <label className="exposure-control">
          <span>曝光 {exposure.toFixed(1)}</span>
          <Slider
            min={0.1}
            max={4}
            step={0.1}
            value={[exposure]}
            aria-label="曝光调节"
            onValueChange={(vals) => {
              if (typeof vals[0] === 'number') setExposure(vals[0])
            }}
          />
        </label>
      </div>
      <div className="envmap-stage">
        {loading && (
          <div className="inspector-empty doc-overlay">
            <LoaderCircle size={14} className="animate-spin" /> 正在解码高动态范围图像…
          </div>
        )}
        {error && <div className="inspector-empty doc-overlay">加载失败：{error}</div>}
        <canvas ref={canvasRef} className="envmap-canvas" />
      </div>
    </div>
  )
}

export default function Model3DViewer({ path, kind }: { path: string; kind: 'model3d' | 'envmap' }) {
  if (kind === 'envmap') return <EnvMapViewer path={path} />

  const url = rawPreviewUrlOf(path)
  const isObj = path.toLowerCase().endsWith('.obj')

  return (
    <div className="model-viewer-root">
      <div className="doc-engine-bar">
        <span className="reply-file-chip-meta">3D 预览 · 左键旋转 · 滚轮缩放 · 右键平移</span>
      </div>
      <div className="model-stage">
        <Canvas camera={{ position: [2.8, 2.0, 3.2], fov: 42 }}>
          <ambientLight intensity={0.75} />
          <directionalLight position={[5, 8, 5]} intensity={1.4} />
          <directionalLight position={[-4, 2, -4]} intensity={0.5} />
          <gridHelper args={[10, 10, '#6e6255', '#423930']} />
          <Suspense fallback={null}>
            {isObj ? <ObjMesh url={url} /> : <GltfMesh url={url} />}
          </Suspense>
          <OrbitControls makeDefault enableDamping />
        </Canvas>
      </div>
    </div>
  )
}
