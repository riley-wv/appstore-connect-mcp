/** Sending a file to Apple: reserve a place, send the parts Apple asks for, then commit. */

import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { open, stat } from 'node:fs/promises'
import { basename, isAbsolute } from 'node:path'
import { pathId, type AppStoreConnectClient } from '../appstore-client.js'

export interface Upload {
  /** Where the asset is created, such as `/v1/appScreenshots`. */
  path: string
  /** The body that creates it. The file's name and size are filled in. */
  body: any
  /** The attributes that the asset's PATCH takes. Not every kind of asset has a checksum. */
  commitAttributes: string[]
  /** Whether the asset can be deleted, to clean up after a failed upload. */
  deletable: boolean
}

export async function checkFile(filePath: string): Promise<{ fileName: string, fileSize: number }> {
  if (!isAbsolute(filePath)) throw new Error(`filePath must be an absolute path, got "${filePath}"`)
  const info = await stat(filePath)
  if (!info.isFile() || info.size === 0) throw new Error(`${filePath} is not a file with content`)
  return { fileName: basename(filePath), fileSize: info.size }
}

async function md5(filePath: string): Promise<string> {
  const hash = createHash('md5')
  for await (const chunk of createReadStream(filePath)) hash.update(chunk)
  return hash.digest('hex')
}

async function sendParts(filePath: string, operations: any[]): Promise<void> {
  const file = await open(filePath)
  try {
    for (const part of operations) {
      const bytes = new Uint8Array(part.length)
      const { bytesRead } = await file.read(bytes, 0, part.length, part.offset)
      if (bytesRead !== part.length) throw new Error(`${filePath} changed while it was being uploaded`)
      // The URL is already signed, so it gets Apple's headers and not our token.
      const response = await fetch(part.url, {
        method: part.method,
        headers: Object.fromEntries((part.requestHeaders ?? []).map((header: any) => [header.name, header.value])),
        body: bytes,
      })
      if (!response.ok) throw new Error(`Uploading ${basename(filePath)} failed with status ${response.status}`)
    }
  } finally {
    await file.close()
  }
}

/** Uploads a file from this computer, and resolves to the asset as Apple describes it afterwards. */
export async function uploadFile(
  api: Pick<AppStoreConnectClient, 'makeRequest'>,
  filePath: string,
  upload: Upload
): Promise<any> {
  const { fileName, fileSize } = await checkFile(filePath)
  const { data } = upload.body
  const body = { ...upload.body, data: { ...data, attributes: { ...data.attributes, fileName, fileSize } } }
  const checksum = await md5(filePath)

  const { data: reserved } = await api.makeRequest(upload.path, { method: 'POST', body })
  const assetPath = `${upload.path}/${pathId(reserved.id)}`
  try {
    await sendParts(filePath, reserved.attributes?.uploadOperations ?? [])

    const attributes: Record<string, unknown> = { uploaded: true }
    if (upload.commitAttributes.includes('sourceFileChecksum')) {
      attributes.sourceFileChecksum = checksum
    } else if (upload.commitAttributes.includes('sourceFileChecksums')) {
      attributes.sourceFileChecksums = { file: { hash: checksum, algorithm: 'MD5' } }
    }
    const committed = await api.makeRequest(assetPath, {
      method: 'PATCH',
      body: { data: { type: data.type, id: reserved.id, attributes } },
    })
    return committed.data
  } catch (error) {
    // Don't leave a half-uploaded asset behind.
    if (upload.deletable) await api.makeRequest(assetPath, { method: 'DELETE' }).catch(() => undefined)
    throw error
  }
}
