import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { downloadFile, installDirectoryArgument } from '../lib/installer.js'

/**
 * Serve one fixed body on an ephemeral local port.
 * @param {Buffer} body - Response body.
 * @param {(request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse) => void} [onRequest] - Extra request handling.
 * @returns {Promise<{url: string, close: () => Promise<void>}>} URL and shutdown hook.
 */
async function serve(body, onRequest) {
  const server = createServer((request, response) => {
    if (onRequest) {
      onRequest(request, response)
      return
    }
    response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(body.length) })
    response.end(body)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  return {
    url: `http://127.0.0.1:${address.port}/installer.exe`,
    close: () => new Promise((resolve, reject) => {
      server.closeAllConnections?.()
      server.close((error) => (error ? reject(error) : resolve()))
    }),
  }
}

test('installDirectoryArgument quotes a path with spaces for NSIS', () => {
  assert.equal(
    installDirectoryArgument('C:\\Program Files\\DeepSeek Harness'),
    '/D="C:\\Program Files\\DeepSeek Harness"',
  )
  assert.equal(installDirectoryArgument('C:\\NoSpace'), '/D="C:\\NoSpace"')
})

test('downloadFile writes a verified installer and reports progress', async () => {
  const body = Buffer.from('verified installer body')
  const digest = createHash('sha256').update(body).digest('hex')
  const server = await serve(body)
  const directory = await mkdtemp(join(tmpdir(), 'dsh-download-'))
  const destination = join(directory, 'installer.exe')
  const progress = []
  try {
    const result = await downloadFile(server.url, destination, {
      expectedSize: body.length,
      algorithm: 'sha256',
      encoding: 'hex',
      expectedHash: digest,
      onProgress(state) { progress.push(state.percent) },
    })
    assert.equal(result.size, body.length)
    assert.equal(result.digest, digest)
    assert.deepEqual(await readFile(destination), body)
    assert.equal(progress.at(-1), 100)
  } finally {
    await server.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('downloadFile discards a file whose digest is wrong', async () => {
  const body = Buffer.from('tampered installer body')
  const server = await serve(body)
  const directory = await mkdtemp(join(tmpdir(), 'dsh-download-'))
  const destination = join(directory, 'installer.exe')
  try {
    await assert.rejects(
      downloadFile(server.url, destination, {
        expectedSize: body.length,
        algorithm: 'sha256',
        encoding: 'hex',
        expectedHash: '0'.repeat(64),
      }),
      (error) => error.code === 'hash',
    )
    await assert.rejects(access(destination))
    await assert.rejects(access(`${destination}.partial`))
  } finally {
    await server.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('downloadFile notices a short body', async () => {
  const server = await serve(Buffer.from('short'), (request, response) => {
    response.writeHead(200, { 'content-length': '10' })
    response.end('short')
  })
  const directory = await mkdtemp(join(tmpdir(), 'dsh-download-'))
  const destination = join(directory, 'installer.exe')
  try {
    await assert.rejects(
      downloadFile(server.url, destination, { expectedSize: 10, timeoutMs: 2000 }),
      (error) => error.code === 'download',
    )
    await assert.rejects(access(`${destination}.partial`))
  } finally {
    await server.close()
    await rm(directory, { recursive: true, force: true })
  }
})
