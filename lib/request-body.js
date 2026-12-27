const MAX_BODY = 1024 * 1024

export function requestInfo(req) {
  return {
    method: req.method, url: req.url, host: req.headers?.host, origin: req.headers?.origin,
    site: req.headers?.['sec-fetch-site'], peer: req.socket?.remoteAddress, encrypted: !!req.socket?.encrypted,
  }
}

export function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

export class BodyError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

// Both endpoints accept only small JSON objects. Detach on early return, but
// do not destroy IncomingMessage before the caller can send a 413/408/503.
export function readJsonBody(req, signal) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    const timer = setTimeout(() => finish(new BodyError(408, 'request body timeout')), 15_000)
    const cancel = () => finish(new BodyError(503, 'request cancelled'))
    const failed = () => finish(new BodyError(400, 'incomplete request body'))
    function finish(error) {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      req.off('data', data)
      req.off('end', end)
      req.off('error', failed)
      req.off('close', failed)
      if (error) {
        reject(error)
        req.resume()
      }
    }
    function data(chunk) {
      size += chunk.length
      if (size > MAX_BODY) return finish(new BodyError(413, 'request body too large'))
      chunks.push(chunk)
    }
    function end() {
      finish()
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim()
        const value = text === '' ? {} : JSON.parse(text)
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error()
        resolve(value)
      } catch {
        reject(new BodyError(400, 'invalid JSON body'))
      }
    }
    if (signal.aborted) return cancel()
    if (req.destroyed || req.aborted) return failed()
    signal.addEventListener('abort', cancel, { once: true })
    req.once('end', end)
    req.once('error', failed)
    req.once('close', failed)
    req.on('data', data)
  })
}
