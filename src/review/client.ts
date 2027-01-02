/**
 * App Review: submissions and their items, the details reviewers are given, and the build under
 * review. Apple's API has no endpoint for App Review's messages, so a rejection shows up only as
 * a state.
 */

import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { basename, isAbsolute } from 'node:path'
import { AppStoreApiError, type AppStoreConnectClient } from '../appstore-client.js'

/**
 * What a submission can hold, by the name of the item's relationship. `appStoreVersionExperiment`
 * is left out: Apple refuses a request that includes both it and its replacement, V2.
 */
const ITEM_KINDS = [
  'appStoreVersion',
  'appCustomProductPageVersion',
  'appStoreVersionExperimentV2',
  'appEvent',
  'appAssetLibraryImage',
  'appAssetLibraryVideo',
  'backgroundAssetVersion',
  'gameCenterAchievementVersion',
  'gameCenterActivityVersion',
  'gameCenterChallengeVersion',
  'gameCenterLeaderboardSetVersion',
  'gameCenterLeaderboardVersion',
  'inAppPurchaseVersion',
  'subscriptionVersion',
  'subscriptionGroupVersion',
  'retentionMessageVersion',
]

const OPEN_STATES = [
  'READY_FOR_REVIEW',
  'WAITING_FOR_REVIEW',
  'IN_REVIEW',
  'UNRESOLVED_ISSUES',
  'CANCELING',
  'COMPLETING',
]

const DETAIL_FIELDS = [
  'contactFirstName',
  'contactLastName',
  'contactPhone',
  'contactEmail',
  'demoAccountRequired',
  'demoAccountName',
  'demoAccountPassword',
  'notes',
] as const

export type ReviewDetailFields = Partial<Record<(typeof DETAIL_FIELDS)[number], string | boolean>>

export interface ReviewItem {
  id: string
  state: string
  /** The relationship that names what is under review, such as `appStoreVersion`. */
  kind: string
  resourceId?: string
  name?: string
  resourceState?: string
}

export interface ReviewSubmission {
  id: string
  state: string
  platform?: string
  submittedDate?: string
  items: ReviewItem[]
}

export interface ReviewAttachment {
  id: string
  fileName: string
  fileSize: number
  state?: string
  errors: string[]
}

export interface ReviewDetails {
  id: string
  contactFirstName?: string
  contactLastName?: string
  contactPhone?: string
  contactEmail?: string
  demoAccountRequired?: boolean
  demoAccountName?: string
  /** Whether a demo password is set. The password itself is never returned. */
  hasDemoAccountPassword: boolean
  notes?: string
  attachments: ReviewAttachment[]
}

const id = encodeURIComponent

function toItem(item: any, included: any[]): ReviewItem {
  const kind = ITEM_KINDS.find((name) => item.relationships?.[name]?.data)
  const link = kind && item.relationships[kind].data
  const resource = link && included.find((other) => other.type === link.type && other.id === link.id)
  const attributes = resource?.attributes ?? {}
  const name = attributes.versionString ?? attributes.referenceName ?? attributes.name ?? attributes.version
  return {
    id: item.id,
    state: item.attributes?.state,
    kind: kind ?? 'unknown item',
    resourceId: link?.id,
    name: name === undefined ? undefined : String(name),
    resourceState: attributes.appVersionState ?? attributes.eventState ?? attributes.state,
  }
}

function toAttachment(attachment: any): ReviewAttachment {
  const { fileName, fileSize, assetDeliveryState } = attachment.attributes ?? {}
  return {
    id: attachment.id,
    fileName,
    fileSize,
    state: assetDeliveryState?.state,
    errors: (assetDeliveryState?.errors ?? []).map((error: any) => error.description || error.code),
  }
}

export class AppReviewClient {
  constructor(private readonly api: Pick<AppStoreConnectClient, 'makeRequest'>) {}

  /** The app's submissions that App Review hasn't finished with, drafts included. */
  async listOpenSubmissions(appId: string, platform?: string): Promise<ReviewSubmission[]> {
    const query = new URLSearchParams({ 'filter[state]': OPEN_STATES.join(','), limit: '200' })
    if (platform) query.set('filter[platform]', platform)
    const response = await this.api.makeRequest(`/v1/apps/${id(appId)}/reviewSubmissions?${query}`)
    return Promise.all((response.data ?? []).map((submission: any) => this.withItems(submission)))
  }

  async listItems(submissionId: string): Promise<ReviewItem[]> {
    const query = new URLSearchParams({ include: ITEM_KINDS.join(','), limit: '200' })
    const response = await this.api.makeRequest(`/v1/reviewSubmissions/${id(submissionId)}/items?${query}`)
    return (response.data ?? []).map((item: any) => toItem(item, response.included ?? []))
  }

  async getDetails(versionId: string): Promise<ReviewDetails | null> {
    const path = `/v1/appStoreVersions/${id(versionId)}`
    let response: any
    try {
      response = await this.api.makeRequest(`${path}/appStoreReviewDetail?include=appStoreReviewAttachments`)
    } catch (error) {
      if (!(error instanceof AppStoreApiError) || error.status !== 404) throw error
      // Either the version has no details yet or there is no such version; the latter throws.
      await this.api.makeRequest(path)
      return null
    }
    if (!response?.data) return null

    const { demoAccountPassword, ...attributes } = response.data.attributes ?? {}
    return {
      ...attributes,
      id: response.data.id,
      hasDemoAccountPassword: Boolean(demoAccountPassword),
      attachments: (response.included ?? [])
        .filter((resource: any) => resource.type === 'appStoreReviewAttachments')
        .map(toAttachment),
    }
  }

  /** Changes the given fields and leaves the rest, creating the details if there are none. */
  async updateDetails(versionId: string, fields: ReviewDetailFields): Promise<void> {
    const attributes = Object.fromEntries(
      DETAIL_FIELDS.filter((name) => fields[name] !== undefined).map((name) => [name, fields[name]])
    )
    if (Object.keys(attributes).length === 0) {
      throw new Error(`Nothing to update: pass at least one of ${DETAIL_FIELDS.join(', ')}`)
    }

    const existing = await this.getDetails(versionId)
    if (existing) {
      await this.api.makeRequest(`/v1/appStoreReviewDetails/${id(existing.id)}`, {
        method: 'PATCH',
        body: { data: { type: 'appStoreReviewDetails', id: existing.id, attributes } },
      })
      return
    }
    await this.api.makeRequest('/v1/appStoreReviewDetails', {
      method: 'POST',
      body: {
        data: {
          type: 'appStoreReviewDetails',
          attributes,
          relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: versionId } } },
        },
      },
    })
  }

  /** Uploads a file from this computer: reserve, send each part, then commit with a checksum. */
  async addAttachment(versionId: string, filePath: string): Promise<ReviewAttachment> {
    if (!isAbsolute(filePath)) throw new Error(`filePath must be an absolute path, got "${filePath}"`)
    const info = await stat(filePath)
    if (!info.isFile() || info.size === 0) throw new Error(`${filePath} is not a file with content`)

    const details = await this.getDetails(versionId)
    if (!details) {
      throw new Error('This version has no App Review details yet. Add them with update_review_details first.')
    }

    const file = await readFile(filePath)
    const reservation = await this.api.makeRequest('/v1/appStoreReviewAttachments', {
      method: 'POST',
      body: {
        data: {
          type: 'appStoreReviewAttachments',
          attributes: { fileName: basename(filePath), fileSize: file.length },
          relationships: {
            appStoreReviewDetail: { data: { type: 'appStoreReviewDetails', id: details.id } },
          },
        },
      },
    })

    const attachmentPath = `/v1/appStoreReviewAttachments/${id(reservation.data.id)}`
    try {
      for (const part of reservation.data.attributes.uploadOperations ?? []) {
        // The URL is already signed, so it gets Apple's headers and not our token.
        const response = await fetch(part.url, {
          method: part.method,
          headers: Object.fromEntries((part.requestHeaders ?? []).map((h: any) => [h.name, h.value])),
          body: new Uint8Array(file.subarray(part.offset, part.offset + part.length)),
        })
        if (!response.ok) throw new Error(`Uploading ${basename(filePath)} failed with status ${response.status}`)
      }
      const committed = await this.api.makeRequest(attachmentPath, {
        method: 'PATCH',
        body: {
          data: {
            type: 'appStoreReviewAttachments',
            id: reservation.data.id,
            attributes: { uploaded: true, sourceFileChecksum: createHash('md5').update(file).digest('hex') },
          },
        },
      })
      return toAttachment(committed.data)
    } catch (error) {
      // Don't leave a half-uploaded attachment on the version.
      await this.api.makeRequest(attachmentPath, { method: 'DELETE' }).catch(() => undefined)
      throw error
    }
  }

  async attachBuild(versionId: string, buildId: string): Promise<void> {
    await this.api.makeRequest(`/v1/appStoreVersions/${id(versionId)}/relationships/build`, {
      method: 'PATCH',
      body: { data: { type: 'builds', id: buildId } },
    })
  }

  /** Marks a rejected item as fixed, or takes it out of its submission. */
  async updateItem(itemId: string, change: { resolved: true } | { removed: true }): Promise<string> {
    const response = await this.api.makeRequest(`/v1/reviewSubmissionItems/${id(itemId)}`, {
      method: 'PATCH',
      body: { data: { type: 'reviewSubmissionItems', id: itemId, attributes: change } },
    })
    return response.data.attributes?.state
  }

  /** Sends an existing submission to App Review, first adding the version if one is given. */
  async submit(submissionId: string, versionId?: string): Promise<ReviewSubmission> {
    if (versionId) {
      const items = await this.listItems(submissionId)
      if (!items.some((item) => holdsVersion(item, versionId))) await this.addVersion(submissionId, versionId)
    }
    return this.updateSubmission(submissionId, { submitted: true })
  }

  /**
   * Sends a version to App Review on its own. Reuses a draft where it can, since Apple limits how
   * many an app may have, but never one holding other items: they would be submitted too.
   */
  async submitVersion(versionId: string): Promise<ReviewSubmission> {
    const version = await this.api.makeRequest(`/v1/appStoreVersions/${id(versionId)}?include=app`)
    const { platform } = version.data.attributes
    const appId = version.data.relationships?.app?.data?.id
    if (!appId) throw new Error(`Apple didn't say which app version ${versionId} belongs to`)

    const open = await this.listOpenSubmissions(appId, platform)
    const current = open.find((submission) => submission.items.some((item) => holdsVersion(item, versionId)))
    if (current?.state === 'UNRESOLVED_ISSUES') {
      throw new Error(
        `This version is in submission ${current.id}, which has unresolved issues. Resolve or remove its rejected items, then call submit_for_review with submissionId "${current.id}".`
      )
    }
    if (current && current.state !== 'READY_FOR_REVIEW') {
      throw new Error(`This version is already in submission ${current.id}, which is ${current.state}`)
    }
    if (current && current.items.length > 1) {
      throw new Error(
        `This version is in draft submission ${current.id} with ${current.items.length - 1} other item(s). To submit them all, call submit_for_review with submissionId "${current.id}".`
      )
    }
    if (current) return this.submit(current.id)

    const empty = open.find((submission) => submission.state === 'READY_FOR_REVIEW' && submission.items.length === 0)
    const submissionId = empty?.id ?? (await this.createSubmission(appId, platform))
    await this.addVersion(submissionId, versionId)
    return this.submit(submissionId)
  }

  async cancel(submissionId: string): Promise<ReviewSubmission> {
    return this.updateSubmission(submissionId, { canceled: true })
  }

  private async withItems(submission: any): Promise<ReviewSubmission> {
    const { state, platform, submittedDate } = submission.attributes ?? {}
    return { id: submission.id, state, platform, submittedDate, items: await this.listItems(submission.id) }
  }

  private async createSubmission(appId: string, platform: string): Promise<string> {
    const response = await this.api.makeRequest('/v1/reviewSubmissions', {
      method: 'POST',
      body: {
        data: {
          type: 'reviewSubmissions',
          attributes: { platform },
          relationships: { app: { data: { type: 'apps', id: appId } } },
        },
      },
    })
    return response.data.id
  }

  private async addVersion(submissionId: string, versionId: string): Promise<void> {
    await this.api.makeRequest('/v1/reviewSubmissionItems', {
      method: 'POST',
      body: {
        data: {
          type: 'reviewSubmissionItems',
          relationships: {
            reviewSubmission: { data: { type: 'reviewSubmissions', id: submissionId } },
            appStoreVersion: { data: { type: 'appStoreVersions', id: versionId } },
          },
        },
      },
    })
  }

  private async updateSubmission(
    submissionId: string,
    attributes: { submitted: true } | { canceled: true }
  ): Promise<ReviewSubmission> {
    const response = await this.api.makeRequest(`/v1/reviewSubmissions/${id(submissionId)}`, {
      method: 'PATCH',
      body: { data: { type: 'reviewSubmissions', id: submissionId, attributes } },
    })
    // The change is made; failing to list the items must not make it look like it wasn't.
    return this.withItems(response.data).catch(() => ({
      id: submissionId,
      state: response.data.attributes?.state,
      items: [],
    }))
  }
}

function holdsVersion(item: ReviewItem, versionId: string): boolean {
  return item.kind === 'appStoreVersion' && item.resourceId === versionId && item.state !== 'REMOVED'
}
