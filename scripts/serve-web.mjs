// ShotCrew local-browser host, 2026. See NOTICE and MODIFICATIONS.md.
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { basename, dirname, extname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { once } from 'node:events'

const { values } = parseArgs({
  options: { project: { type: 'string' }, port: { type: 'string', default: '0' } }
})
if (!values.project || !/\.blockout\/?$/i.test(values.project))
  throw Error('Use --project /path/to/Project.blockout [--port 4317]')
const port = Number(values.port)
if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('Invalid port')
await mkdir(values.project, { recursive: true })
const root = await realpath(values.project)
const site = fileURLToPath(new URL('../out/web/', import.meta.url))
await stat(join(site, 'index.html'))
const folder = 'project'
const platform = process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux'
const version = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version
const mime = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.html': 'text/html',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm'
}

// Never traverse a symlink within the selected workspace, including on reads.
async function confined(base, name) {
  if (
    !name ||
    isAbsolute(name) ||
    /[\\\0]/.test(name) ||
    name.split('/').some((x) => !x || x === '.' || x === '..')
  )
    throw Error('Invalid relative path')
  let target = base
  for (const part of name.split('/')) {
    target = join(target, part)
    const entry = await lstat(target).catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
    if (entry?.isSymbolicLink()) throw Error('Symbolic links are not project files')
  }
  return target
}
function documentPath(value) {
  if (typeof value !== 'string' || !value.startsWith(folder + '/exports/'))
    throw Error('Expected an export path')
  return confined(root, value.slice(folder.length + 1))
}
async function atomic(path, bytes) {
  await mkdir(dirname(path), { recursive: true })
  const tmp = join(dirname(path), '.partial-' + randomUUID())
  try {
    await writeFile(tmp, bytes, { flag: 'wx' })
    await rename(tmp, path)
  } finally {
    await rm(tmp, { force: true })
  }
}
async function readBody(req, limit) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > limit) throw Error('Request exceeds limit')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, total)
}
async function readState(path) {
  try {
    const s = await stat(path)
    return { json: await readFile(path, 'utf8'), time: s.mtimeMs }
  } catch (e) {
    if (e.code === 'ENOENT') return { json: null, time: 0 }
    throw e
  }
}
function startEncoder(args) {
  const child = spawn(
    process.env.BLOCKOUT_FFMPEG || 'ffmpeg',
    ['-hide_banner', '-loglevel', 'error', '-nostdin', ...args],
    { stdio: ['pipe', 'ignore', 'pipe'] }
  )
  let log = ''
  child.stderr.on('data', (v) => {
    log = (log + v.toString()).slice(-4000)
  })
  child.stdin.on('error', () => {})
  const closed = new Promise((done) => {
    child.once('error', (err) => done({ code: 1, log: err.message }))
    child.once('close', (code) => done({ code: code ?? 1, log }))
  })
  return { child, closed }
}
const revisionOf = (json) => (json === null ? 'empty' : createHash('sha256').update(json).digest('hex'))
let pendingSave = Promise.resolve()
const jobs = new Map()
const busyPaths = new Set()
async function finish(job, cancel) {
  jobs.delete(job.id)
  try {
    if (cancel) job.child.kill('SIGKILL')
    else job.child.stdin.end()
    const result = await job.closed
    if (!cancel && result.code === 0 && job.count === job.expected) await rename(job.tmp, job.out)
    else if (!result.code) return { code: 1, log: 'Frame count mismatch or cancelled' }
    return result
  } finally {
    busyPaths.delete(job.out)
    await rm(job.tmp, { force: true })
  }
}
const expire = setInterval(() => {
  for (const job of jobs.values())
    if (Date.now() - job.last > 10 * 60 * 1000) void finish(job, true).catch(console.error)
}, 60000).unref()

async function handle(req, res) {
  const authority = '127.0.0.1:' + server.address().port
  if (
    req.headers.host !== authority ||
    (req.headers.origin && req.headers.origin !== 'http://' + authority)
  ) {
    res.writeHead(403).end()
    return
  }
  const url = new URL(req.url, 'http://' + authority)
  const route = url.pathname.slice(5),
    param = (k) => url.searchParams.get(k)
  res.setHeader('X-Content-Type-Options', 'nosniff')
  if (!url.pathname.startsWith('/api/')) {
    if (req.method !== 'GET') {
      res.writeHead(405).end()
      return
    }
    const name = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1))
    const file = await confined(site, name)
    if (!(await stat(file)).isFile()) throw Error('Not a file')
    res.setHeader('Content-Type', mime[extname(file)] || 'application/octet-stream')
    createReadStream(file)
      .on('error', () => res.destroy())
      .pipe(res)
    return
  }
  if (req.headers['x-blockout-local'] !== '1') {
    res.writeHead(403).end()
    return
  }
  res.setHeader('Cache-Control', 'no-store')
  const reply = (value) => {
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(value))
  }
  const data = async () => JSON.parse((await readBody(req, 32 * 1024 ** 2)).toString())
  if (req.method === 'GET') {
    if (route === 'info')
      return reply({
        folder,
        name: basename(root, '.blockout'),
        version,
        platform: {
          platform,
          isMac: platform === 'macos',
          primaryModifier: platform === 'macos' ? '⌘' : 'Ctrl',
          alternateModifier: platform === 'macos' ? '⌥' : 'Alt',
          showInFolderLabel: 'Open export folder'
        }
      })
    if (route === 'project') {
      const main = await readState(await confined(root, 'project.json')),
        backup = await readState(await confined(root, '.autosave/project.autosave.json'))
      return reply({
        folder,
        revision: revisionOf(main.json),
        json: main.json,
        backupJson: backup.json,
        backupNewer: backup.time > main.time + 1500 && backup.json !== main.json
      })
    }
    if (route === 'file') {
      const path = param('path')
      if (!/^(assets|scans|references|refs|reference)\//.test(path)) throw Error('Invalid import path')
      const file = await confined(root, path)
      await stat(file)
      res.setHeader('Content-Type', 'application/octet-stream')
      createReadStream(file)
        .on('error', () => res.destroy())
        .pipe(res)
      return
    }
    if (route === 'presets') {
      const dir = await confined(root, '.presets')
      const files = await readdir(dir).catch((e) => {
        if (e.code === 'ENOENT') return []
        throw e
      })
      const list = []
      for (const name of files.filter((n) => /^[\w-]+\.json$/.test(n))) {
        const { payload, ...meta } = JSON.parse(
          await readFile(await confined(root, '.presets/' + name), 'utf8')
        )
        list.push(meta)
      }
      return reply(list.sort((a, b) => b.savedAt.localeCompare(a.savedAt)))
    }
    if (route === 'presets/load') {
      const id = param('id')
      if (!/^[a-f0-9-]{36}$/.test(id)) throw Error('Invalid preset')
      return reply(
        JSON.stringify(
          JSON.parse(await readFile(await confined(root, '.presets/' + id + '.json'), 'utf8')).payload
        )
      )
    }
    res.writeHead(404).end()
    return
  }
  if (req.method !== 'POST') {
    res.writeHead(405).end()
    return
  }
  if (route === 'project' || route === 'backup') {
    const body = await readBody(req, 32 * 1024 ** 2)
    const doc = JSON.parse(body)
    if (!Array.isArray(doc.scenes)) throw Error('Invalid project')
    const expected = param('revision')
    const commit = pendingSave.then(async () => {
      const projectPath = await confined(root, 'project.json')
      const current = await readState(projectPath)
      if (revisionOf(current.json) !== expected)
        throw Error('Project changed on disk. Reopen it before saving.')
      await atomic(
        route === 'project' ? projectPath : await confined(root, '.autosave/project.autosave.json'),
        body
      )
      return route === 'project' ? revisionOf(body) : expected
    })
    pendingSave = commit.catch(() => {})
    return reply({ revision: await commit })
  }
  if (route === 'import') {
    const kind = param('kind'),
      name = param('name')
    if (!['assets', 'scans', 'refs'].includes(kind) || !name || basename(name) !== name)
      throw Error('Invalid import')
    const rel = kind + '/' + randomUUID() + '-' + name
    await atomic(await confined(root, rel), await readBody(req, 256 * 1024 ** 2))
    return reply({ relativePath: rel, name: basename(name, extname(name)) })
  }
  if (route === 'output') {
    await atomic(await documentPath(param('path')), await readBody(req, 128 * 1024 ** 2))
    return reply(true)
  }
  if (route === 'reveal') {
    const path = await documentPath(param('path'))
    const entry = await stat(path)
    const target = entry.isDirectory() ? path : dirname(path)
    const opener =
      process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open'
    const child = spawn(opener, [target], { stdio: 'ignore' })
    await once(child, 'spawn')
    child.unref()
    return reply(true)
  }
  if (route === 'presets/save') {
    const { name, payload } = await data()
    const id = randomUUID()
    await atomic(
      await confined(root, '.presets/' + id + '.json'),
      JSON.stringify({
        id,
        name,
        savedAt: new Date().toISOString(),
        entityCount: payload.entities?.length ?? 0,
        payload
      })
    )
    return reply({ ok: true, id })
  }
  if (route === 'presets/delete') {
    const id = param('id')
    if (!/^[a-f0-9-]{36}$/.test(id)) throw Error('Invalid preset')
    await rm(await confined(root, '.presets/' + id + '.json'))
    return reply(true)
  }
  if (route === 'encoder/start') {
    const { id, out: relativeOut, width, height, fps, framesExpected } = await data()
    if (
      !/^[\w-]{1,120}$/.test(id) ||
      jobs.has(id) ||
      jobs.size >= 3 ||
      ![width, height].every((v) => Number.isInteger(v) && v >= 2 && v <= 8192 && v % 2 === 0) ||
      width * height > 16777216 ||
      !Number.isFinite(fps) ||
      fps < 1 ||
      fps > 120 ||
      !Number.isInteger(framesExpected) ||
      framesExpected < 1
    )
      throw Error('Invalid export settings or busy')
    const out = await documentPath(relativeOut)
    if (!out.endsWith('.mp4') || busyPaths.has(out)) throw Error('Invalid or busy export')
    await mkdir(dirname(out), { recursive: true })
    const tmp = join(dirname(out), '.' + randomUUID() + '.mp4')
    const encoder = startEncoder([
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      '-s',
      width + 'x' + height,
      '-framerate',
      String(fps),
      '-i',
      'pipe:0',
      '-vf',
      'vflip',
      '-c:v',
      'libx264',
      '-preset',
      'medium',
      '-crf',
      '18',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      tmp
    ])
    jobs.set(id, {
      id,
      out,
      tmp,
      ...encoder,
      bytes: width * height * 4,
      expected: framesExpected,
      count: 0,
      last: Date.now()
    })
    busyPaths.add(out)
    return reply(true)
  }
  if (route.startsWith('encoder/')) {
    const job = jobs.get(param('id'))
    if (!job) throw Error('Export job not found')
    job.last = Date.now()
    if (route === 'encoder/frame') {
      try {
        const frame = await readBody(req, job.bytes)
        if (frame.length !== job.bytes || job.count >= job.expected)
          throw Error('Unexpected frame size or count')
        await new Promise((ok, no) => job.child.stdin.write(frame, (e) => (e ? no(e) : ok())))
        job.count++
        return reply(true)
      } catch (e) {
        await finish(job, true)
        throw e
      }
    }
    if (route === 'encoder/end' || route === 'encoder/cancel')
      return reply(await finish(job, route === 'encoder/cancel'))
  }
  if (route === 'concat') {
    const { out, inputs } = await data()
    if (!Array.isArray(inputs) || !inputs.length || inputs.length > 2000) throw Error('Invalid clip list')
    const target = await documentPath(out)
    const files = await Promise.all(inputs.map(documentPath))
    if (![target, ...files].every((p) => p.endsWith('.mp4'))) throw Error('Expected MP4 clips')
    await mkdir(dirname(target), { recursive: true })
    const tmp = join(dirname(target), '.' + randomUUID() + '.mp4'),
      list = tmp + '.txt'
    try {
      await writeFile(list, files.map((f) => "file '" + f.replaceAll("'", "'\\''") + "'").join('\n'), {
        flag: 'wx'
      })
      const enc = startEncoder([
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        list,
        '-c',
        'copy',
        '-movflags',
        '+faststart',
        tmp
      ])
      enc.child.stdin.end()
      const result = await enc.closed
      if (result.code) throw Error(result.log)
      await rename(tmp, target)
      return reply({ ok: true })
    } finally {
      await rm(list, { force: true })
      await rm(tmp, { force: true })
    }
  }
  res.writeHead(404).end()
}
const server = createServer((req, res) => {
  handle(req, res).catch((err) => {
    if (res.headersSent) res.destroy()
    else
      res
        .writeHead(err.code === 'ENOENT' ? 404 : 400, { 'Content-Type': 'text/plain; charset=utf-8' })
        .end(err.message)
  })
})
server.listen(port, '127.0.0.1', () =>
  console.log('Blockout local: http://127.0.0.1:' + server.address().port + '/\nProject: ' + root)
)
for (const sig of ['SIGTERM', 'SIGINT'])
  process.once(sig, async () => {
    clearInterval(expire)
    server.close()
    await Promise.allSettled([...jobs.values()].map((job) => finish(job, true)))
    process.exit(0)
  })
