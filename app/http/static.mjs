import { readFileSync } from 'node:fs'
import { extname, resolve, sep } from 'node:path'
import { HttpError } from './errors.mjs'

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
}

export function sendFile(res, filePath, contentType) {
  const content = readFileSync(filePath)
  res.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'Content-Length': content.length,
  })
  res.end(content)
}

/**
 * 只服务 static 根目录下的文件；/static/ 前缀映射到根目录。
 * 返回 true 表示已处理，false 表示不是静态请求。
 */
export function serveStatic(req, res, rootDir, pathname) {
  if (!['GET', 'HEAD'].includes(req.method)) throw new HttpError('method not allowed', 405)

  let relative
  if (pathname === '/' || pathname === '/index.html') relative = '/index.html'
  else if (pathname.startsWith('/static/')) relative = pathname.slice('/static'.length)
  else return false

  const root = resolve(rootDir)
  const target = resolve(root, '.' + relative)
  if (target !== root && !target.startsWith(root + sep)) throw new HttpError('非法路径', 400)

  let content
  try {
    content = readFileSync(target)
  } catch {
    throw new HttpError('文件不存在', 404)
  }
  const type = MIME_TYPES[extname(target).toLowerCase()] || 'application/octet-stream'
  res.writeHead(200, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'Content-Length': content.length,
  })
  if (req.method === 'HEAD') res.end()
  else res.end(content)
  return true
}
