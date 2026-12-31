/** The App Review tools: what clients see, and how each call maps to the review client. */

import type { AppReviewClient, ReviewDetailFields, ReviewDetails, ReviewItem, ReviewSubmission } from './client.js'

const text = (description: string) => ({ type: 'string', description })
const flag = (description: string) => ({ type: 'boolean', description })
const confirm = (effect: string) => ({
  type: 'boolean',
  const: true,
  description: `Must be true. ${effect} Set it only when the user has asked for this.`,
})

const submissionId = text('The review submission ID, from get_review_status')
const itemId = text('The review submission item ID, from get_review_status')
const versionId = text('The ID of the app store version, from list_app_store_versions')

const NO_MESSAGES =
  "Apple's API doesn't include App Review's messages. Ask the user to paste the rejection message from App Store Connect (Apps > View App Review Issues & Messages); replies to App Review are also sent there."

interface ReviewTool {
  name: string
  description: string
  inputSchema: {
    type: 'object'
    properties: Record<string, { type: string, description: string, const?: boolean }>
    required: string[]
  }
  annotations?: { readOnlyHint: boolean }
}

const REVIEW_TOOLS: ReviewTool[] = [
  {
    name: 'get_review_status',
    description: `List an app's open App Review submissions and their items, showing what was rejected. ${NO_MESSAGES}`,
    inputSchema: {
      type: 'object',
      properties: { appId: text('The App Store Connect app ID') },
      required: ['appId'],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_review_details',
    description:
      'Get what App Review is told about a version: contact, demo account, notes and attachments. Says whether a demo password is set, but not what it is.',
    inputSchema: { type: 'object', properties: { versionId }, required: ['versionId'] },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'update_review_details',
    description:
      'Update what App Review is told about a version, such as a working demo account or notes that answer a rejection. Fields left out keep their value.',
    inputSchema: {
      type: 'object',
      properties: {
        versionId,
        contactFirstName: text("The contact's first name"),
        contactLastName: text("The contact's last name"),
        contactPhone: text("The contact's phone number, with country code"),
        contactEmail: text("The contact's email address"),
        demoAccountRequired: flag('Whether reviewers need to sign in to test the app'),
        demoAccountName: text('User name of the demo account'),
        demoAccountPassword: text('Password of the demo account'),
        notes: text('Notes for the reviewer'),
      },
      required: ['versionId'],
    },
  },
  {
    name: 'add_review_attachment',
    description: 'Upload a file from this computer for App Review to see, such as a demo video or a document.',
    inputSchema: {
      type: 'object',
      properties: { versionId, filePath: text('Absolute path of the file') },
      required: ['versionId', 'filePath'],
    },
  },
  {
    name: 'attach_build_to_version',
    description:
      'Set the build that an app store version ships, replacing the current one. Use it to swap in a fixed build after a rejection.',
    inputSchema: {
      type: 'object',
      properties: { versionId, buildId: text('The build ID, from get_builds') },
      required: ['versionId', 'buildId'],
    },
  },
  {
    name: 'resolve_review_item',
    description:
      'Mark a rejected item as fixed. Do this after fixing it, for each rejected item, then call submit_for_review with the submission ID.',
    inputSchema: { type: 'object', properties: { itemId }, required: ['itemId'] },
  },
  {
    name: 'remove_review_item',
    description: 'Take a rejected item out of its submission so that the other items can go ahead without it.',
    inputSchema: {
      type: 'object',
      properties: { itemId, confirm: confirm("A removed item can't be added back to the same submission.") },
      required: ['itemId', 'confirm'],
    },
  },
  {
    name: 'submit_for_review',
    description:
      'Send to App Review. Pass versionId to submit a version on its own, submissionId to submit a draft or resubmit after a rejection, or both to add the version to that draft first.',
    inputSchema: {
      type: 'object',
      properties: { versionId, submissionId, confirm: confirm('This sends the app to Apple.') },
      required: ['confirm'],
    },
  },
  {
    name: 'cancel_review',
    description: 'Withdraw a submission from App Review.',
    inputSchema: {
      type: 'object',
      properties: { submissionId, confirm: confirm('The submission loses its place in the queue.') },
      required: ['submissionId', 'confirm'],
    },
  },
]

/**
 * The tools to offer. Without `localFiles`, the one that reads a file from this computer is left
 * out: over HTTP the caller may be someone else.
 */
export function reviewTools({ localFiles }: { localFiles: boolean }) {
  return REVIEW_TOOLS.filter((tool) => localFiles || tool.name !== 'add_review_attachment')
}

function describeItem(item: ReviewItem): string {
  const name = item.name ? ` ${item.name}` : ''
  const state = item.resourceState ? `, ${item.resourceState}` : ''
  return `${item.state}: ${item.kind}${name} (ID ${item.resourceId ?? 'unknown'}${state})\n     Item ID: ${item.id}`
}

function describeSubmission(submission: ReviewSubmission): string {
  return [
    `Submission ${submission.id}`,
    `   • State: ${submission.state}`,
    submission.platform && `   • Platform: ${submission.platform}`,
    submission.submittedDate && `   • Submitted: ${submission.submittedDate}`,
    ...submission.items.map((item) => `   • ${describeItem(item)}`),
  ]
    .filter(Boolean)
    .join('\n')
}

function describeStatus(appId: string, submissions: ReviewSubmission[]): string {
  if (submissions.length === 0) {
    return `App ${appId} has no open App Review submissions. list_app_store_versions shows the state of each version.`
  }
  const parts = submissions.map(describeSubmission)
  if (submissions.some((submission) => submission.state === 'UNRESOLVED_ISSUES')) {
    parts.push(
      `${NO_MESSAGES}\n\nOnce it's fixed: resolve_review_item (or remove_review_item) for each rejected item, then submit_for_review with the submission ID.`
    )
  }
  return parts.join('\n\n')
}

function describeDetails(versionId: string, details: ReviewDetails | null): string {
  if (!details) return `Version ${versionId} has no App Review details yet. Add them with update_review_details.`
  const contact = [details.contactFirstName, details.contactLastName].filter(Boolean).join(' ')
  const attachments = details.attachments.map(
    (file) =>
      `   • ${file.fileName} (${file.fileSize} bytes, ${file.state ?? 'state unknown'})${file.errors.length ? `: ${file.errors.join('; ')}` : ''}`
  )
  return [
    `App Review details for version ${versionId}:`,
    `• Contact: ${contact || 'not set'}`,
    `• Phone: ${details.contactPhone || 'not set'}`,
    `• Email: ${details.contactEmail || 'not set'}`,
    `• Demo account required: ${details.demoAccountRequired ? 'yes' : 'no'}`,
    `• Demo account name: ${details.demoAccountName || 'not set'}`,
    `• Demo account password: ${details.hasDemoAccountPassword ? 'set' : 'not set'}`,
    `• Notes: ${details.notes || 'none'}`,
    `• Attachments: ${attachments.length || 'none'}`,
    ...attachments,
  ].join('\n')
}

/** Runs a review tool. Resolves to undefined if `name` isn't one that is on offer. */
export async function callReviewTool(
  review: AppReviewClient,
  name: string,
  args: Record<string, unknown> = {},
  options: { localFiles: boolean }
): Promise<string | undefined> {
  const tool = reviewTools(options).find((candidate) => candidate.name === name)
  if (!tool) return undefined

  // The SDK's low-level server doesn't check arguments against the schema.
  for (const [key, schema] of Object.entries(tool.inputSchema.properties)) {
    if (key === 'confirm' || args[key] === undefined) continue
    if (typeof args[key] !== schema.type) throw new Error(`${key} must be a ${schema.type}`)
  }
  for (const key of tool.inputSchema.required) {
    if (key === 'confirm') {
      if (args.confirm !== true) throw new Error(`Not done: ${name} needs confirm: true, once the user has asked for it`)
    } else if (!args[key]) {
      throw new Error(`${key} is required`)
    }
  }
  const input = args as Record<string, string>

  switch (name) {
    case 'get_review_status':
      return describeStatus(input.appId, await review.listOpenSubmissions(input.appId))

    case 'get_review_details':
      return describeDetails(input.versionId, await review.getDetails(input.versionId))

    case 'update_review_details':
      await review.updateDetails(input.versionId, args as ReviewDetailFields)
      return `Updated the App Review details of version ${input.versionId}`

    case 'add_review_attachment': {
      const file = await review.addAttachment(input.versionId, input.filePath)
      return `Uploaded ${file.fileName} (${file.state ?? 'state unknown'}). Apple checks it in the background; get_review_details shows the result.`
    }

    case 'attach_build_to_version':
      await review.attachBuild(input.versionId, input.buildId)
      return `Version ${input.versionId} now uses build ${input.buildId}`

    case 'resolve_review_item': {
      const state = await review.updateItem(input.itemId, { resolved: true })
      return `Marked item ${input.itemId} as resolved (now ${state}). Nothing is sent to Apple until submit_for_review.`
    }

    case 'remove_review_item': {
      const state = await review.updateItem(input.itemId, { removed: true })
      return `Removed item ${input.itemId} from its submission (now ${state})`
    }

    case 'submit_for_review': {
      if (!input.submissionId && !input.versionId) throw new Error('Pass versionId, submissionId or both')
      const submission = input.submissionId
        ? await review.submit(input.submissionId, input.versionId)
        : await review.submitVersion(input.versionId)
      return `Sent to App Review.\n\n${describeSubmission(submission)}`
    }

    case 'cancel_review':
      return `Asked Apple to cancel the submission.\n\n${describeSubmission(await review.cancel(input.submissionId))}`
  }
}
