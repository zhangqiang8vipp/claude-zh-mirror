import test from 'node:test'
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createWorkbenchServer } from '../server/index.mjs'
import { getMediaInfo, getPreviewInfo, WorkspaceFiles } from '../server/files.mjs'
import { extractReplyFileRefs, resolveClickedCodePath } from '../src/lib/reply-files.ts'

test('getPreviewInfo maps Office, PDF, 3D, EXR, Zip, SQLite, CSV, and code safely', () => {
  assert.equal(getPreviewInfo('/home/claude/doc.pdf').previewKind, 'pdf')
  assert.equal(getPreviewInfo('/home/claude/notes.docx').previewKind, 'docx')
  assert.equal(getPreviewInfo('/home/claude/deck.pptx').previewKind, 'pptx')
  assert.equal(getPreviewInfo('/home/claude/sheet.xlsx').previewKind, 'xlsx')
  assert.equal(getPreviewInfo('/home/claude/data.csv').previewKind, 'csv')
  assert.equal(getPreviewInfo('/home/claude/char.glb').previewKind, 'model3d')
  assert.equal(getPreviewInfo('/home/claude/saloon.hdr').previewKind, 'envmap')
  assert.equal(getPreviewInfo('/home/claude/frame.exr').previewKind, 'envmap')
  assert.equal(getPreviewInfo('/home/claude/pack.zip').previewKind, 'zip')
  assert.equal(getPreviewInfo('/home/claude/app.sqlite').previewKind, 'sqlite')
  assert.equal(getPreviewInfo('/home/claude/scene.py').previewKind, 'code')
  assert.equal(getPreviewInfo('/home/claude/evil.svg').previewKind, null)
  assert.equal(getPreviewInfo('/home/claude/run.exe').previewKind, null)
})

test('getMediaInfo classifies safe media extensions and rejects svg/executables', () => {
  assert.deepEqual(getMediaInfo('/home/claude/a.png'), { mediaKind: 'image', mimeType: 'image/png' })
  assert.deepEqual(getMediaInfo('/home/claude/clip.MP4'), { mediaKind: 'video', mimeType: 'video/mp4' })
  assert.deepEqual(getMediaInfo('/home/claude/sound.wav'), { mediaKind: 'audio', mimeType: 'audio/wav' })
  assert.deepEqual(getMediaInfo('/home/claude/evil.svg'), { mediaKind: null, mimeType: null })
  assert.deepEqual(getMediaInfo('/home/claude/run.exe'), { mediaKind: null, mimeType: null })
})

test('extractReplyFileRefs resolves directory prefix + bare names and skips fenced code/commands', () => {
  const md = [
    'These two stills are ready in `/home/claude/projects/si-short-dramas/im-home/`:',
    '- `still-reading.png`: reading',
    '- `still-smile.png`: smiling',
    'Finished video: `im-home-5s.mp4`, project `final.blend`.',
    'Ignore `ffmpeg -i bad.mp4` and `example.com`.',
    '```bash',
    'cat `/home/claude/secret.png`',
    '```',
    'And also `/home/claude/projects/si-short-dramas/realism-5s/out/marbles-5s.mp4`.',
  ].join('\n')

  const refs = extractReplyFileRefs(md, '/home/claude/projects/si-short-dramas')
  const paths = refs.map((r) => r.posixPath)
  assert.deepEqual(paths, [
    '/home/claude/projects/si-short-dramas/im-home',
    '/home/claude/projects/si-short-dramas/im-home/still-reading.png',
    '/home/claude/projects/si-short-dramas/im-home/still-smile.png',
    '/home/claude/projects/si-short-dramas/im-home/im-home-5s.mp4',
    '/home/claude/projects/si-short-dramas/im-home/final.blend',
    '/home/claude/projects/si-short-dramas/realism-5s/out/marbles-5s.mp4',
  ])
  assert.equal(resolveClickedCodePath('still-smile.png', refs, '/home/claude'), '/home/claude/projects/si-short-dramas/im-home/still-smile.png')
})

test('server exposes /api/files/stat, Range-enabled /api/files/media, and blocks unsafe paths', async () => {
  const dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'claude-zh-media-'))
  const sampleBytes = Buffer.from('0123456789abcdef')
  const sampleFile = path.join(dataDir, 'clip.mp4')
  await fsp.writeFile(sampleFile, sampleBytes)

  const fakeFiles = new WorkspaceFiles()
  fakeFiles.statBatch = async (paths) => ({
    items: paths.map((p) =>
      p === '/home/claude/clip.mp4'
        ? { path: p, exists: true, kind: 'file', size: sampleBytes.length, mtime: 1, mediaKind: 'video', mimeType: 'video/mp4', uncPath: sampleFile }
        : { path: p, exists: false, kind: null, size: null, mtime: null, mediaKind: null, mimeType: null, uncPath: '' },
    ),
  })
  fakeFiles.resolveMediaFile = async (p) => {
    if (p === '/home/claude/clip.mp4') {
      return { path: p, uncPath: sampleFile, size: sampleBytes.length, mediaKind: 'video', mimeType: 'video/mp4', mtimeMs: 1 }
    }
    throw Object.assign(new Error('unsupported media file type'), { statusCode: 415 })
  }
  fakeFiles.revealOrOpen = async (p, action) => {
    if (p.endsWith('.exe') && action === 'open') {
      throw Object.assign(new Error('blocked executable'), { statusCode: 403 })
    }
    if (p.startsWith('/mnt/')) {
      throw Object.assign(new Error('blocked mount'), { statusCode: 400 })
    }
    return { action, path: p, uncPath: `\\\\wsl.localhost\\claude${p.replaceAll('/', '\\')}` }
  }

  const app = await createWorkbenchServer({
    port: 0,
    host: '127.0.0.1',
    dataDir,
    files: fakeFiles,
    translator: { async incoming(t) { return { text: t, translated: false } }, async outgoing(t) { return { text: t, translated: false } } },
    desktop: { async stop() {} },
    log: { log() {}, warn() {}, error() {} },
  })
  await app.start()
  const base = `http://127.0.0.1:${app.server.address().port}`
  try {
    const statRes = await fetch(`${base}/api/files/stat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ paths: ['/home/claude/clip.mp4', '/home/claude/missing.png'] }),
    })
    assert.equal(statRes.status, 200)
    const statJson = await statRes.json()
    assert.equal(statJson.items[0].exists, true)
    assert.equal(statJson.items[0].mediaKind, 'video')
    assert.equal(statJson.items[1].exists, false)

    const fullRes = await fetch(`${base}/api/files/media?path=${encodeURIComponent('/home/claude/clip.mp4')}`)
    assert.equal(fullRes.status, 200)
    assert.equal(fullRes.headers.get('content-type'), 'video/mp4')
    assert.equal(fullRes.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(fullRes.headers.get('accept-ranges'), 'bytes')
    assert.equal(Buffer.from(await fullRes.arrayBuffer()).toString(), '0123456789abcdef')

    const rangeRes = await fetch(`${base}/api/files/media?path=${encodeURIComponent('/home/claude/clip.mp4')}`, {
      headers: { Range: 'bytes=2-5' },
    })
    assert.equal(rangeRes.status, 206)
    assert.equal(rangeRes.headers.get('content-range'), 'bytes 2-5/16')
    assert.equal(Buffer.from(await rangeRes.arrayBuffer()).toString(), '2345')

    const badRange = await fetch(`${base}/api/files/media?path=${encodeURIComponent('/home/claude/clip.mp4')}`, {
      headers: { Range: 'bytes=999-1000' },
    })
    assert.equal(badRange.status, 416)

    const badType = await fetch(`${base}/api/files/media?path=${encodeURIComponent('/home/claude/evil.svg')}`)
    assert.equal(badType.status, 415)

    const blockExe = await fetch(`${base}/api/files/reveal`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: '/home/claude/run.exe', action: 'open' }),
    })
    assert.equal(blockExe.status, 403)

    const blockMnt = await fetch(`${base}/api/files/reveal`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: '/mnt/c/Windows', action: 'reveal' }),
    })
    assert.equal(blockMnt.status, 400)
  } finally {
    await app.stop()
    await fsp.rm(dataDir, { recursive: true, force: true })
  }
})
