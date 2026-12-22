import { HttpError } from './errors.mjs'

// 同步导入支持 JSON 快照或 base64 DB 上传；默认放宽到 32MB。
const MAX_BODY = Number(process.env.WORKBENCH_MAX_BODY) || 32 * 1024 * 1024

export function sendJson(res, status, body) {
  const data = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(data),
  })
  res.end(data)
}

export function sendData(res, status, data) {
  sendJson(res, status, { ok: true, data })
}

export function sendError(res, status, message) {
  sendJson(res, status, { ok: false, error: { message } })
}

export function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    let tooLarge = false
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY) {
        tooLarge = true
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (tooLarge) return reject(new HttpError('请求体过大', 413))
      try {
        const raw = Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, '')
        const data = JSON.parse(raw)
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('invalid')
        resolve(data)
      } catch {
        reject(new HttpError('请求体必须是 JSON 对象'))
      }
    })
    req.on('error', reject)
  })
}

export async function handleJsonWrite(req, res) {
  const contentType = String(req.headers['content-type'] || '').toLowerCase()
  if (!contentType.startsWith('application/json')) {
    sendError(res, 415, 'Content-Type 必须是 application/json')
    return null
  }
  return readJsonBody(req)
}
