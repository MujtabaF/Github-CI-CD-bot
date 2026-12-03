import * as core from '@actions/core'
import * as github from '@actions/github'
import type { FailedStep } from './build_analyzer.js'
import { trimLog, type TrimResult } from './log_trimmer.js'

// Every log line starts with a time like 2026-11-27T20:01:12.3456789Z.
// GitHub's step times only go down to the second, so we compare the first 19
// characters (2026-11-27T20:01:12). Strings of the same length in this format
// sort in time order, so a plain string comparison is enough.
const LINE_TIME_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})/

/**
 * Keeps only the log lines from the failed step: the ones stamped between its
 * start and end times (both included). A pure function.
 *
 * A line with no timestamp (the rest of a multi-line message) stays with the
 * line before it. If GitHub gave no step times, the whole log is returned and
 * the trimmer does the rest.
 */
export function extractStepLog(
  log: string,
  startedAt: string | null,
  completedAt: string | null
): string {
  if (!startedAt || !completedAt) return log

  const start = startedAt.slice(0, 19)
  const end = completedAt.slice(0, 19)

  const kept: string[] = []
  let inside = false
  // The first line of a GitHub log can start with an invisible BOM character.
  for (const line of log.replace(/^\uFEFF/, '').split('\n')) {
    const match = LINE_TIME_RE.exec(line)
    if (match) inside = match[1] >= start && match[1] <= end
    if (inside) kept.push(line)
  }
  return kept.join('\n')
}

/**
 * Downloads the failed job's log and cuts out the failed step.
 *
 * Returns null, with a warning, when GitHub will not give the log (403, 404
 * or 410). Never fails the action for that, like upsertComment on a 403.
 */
export async function getFailedStepLog(
  failed: FailedStep
): Promise<string | null> {
  const { owner, repo } = github.context.repo
  const octokit = github.getOctokit(core.getInput('github-token'))

  let data: unknown
  try {
    const response = await octokit.rest.actions.downloadJobLogsForWorkflowRun({
      owner,
      repo,
      job_id: failed.jobId
    })
    data = response.data
  } catch (error) {
    const status = statusOf(error)
    if (status === 403 || status === 404 || status === 410) {
      core.warning(
        `Could not download the log for job "${failed.jobName}" (HTTP ${status}).`
      )
      return null
    }
    throw error
  }

  return extractStepLog(toText(data), failed.startedAt, failed.completedAt)
}

/**
 * Downloads the failed step's log and passes it to the log trimmer. This is
 * what the AI explanation gets to read.
 */
export async function getTrimmedStepLog(
  failed: FailedStep
): Promise<TrimResult | null> {
  const stepLog = await getFailedStepLog(failed)
  return stepLog === null ? null : trimLog(stepLog)
}

// The log comes back as plain text, but depending on the HTTP client it can
// arrive as a string or as raw bytes. Accept both.
function toText(data: unknown): string {
  if (typeof data === 'string') return data
  if (typeof data === 'object' && data !== null && 'byteLength' in data) {
    return new TextDecoder().decode(data as ArrayBuffer)
  }
  throw new Error('GitHub returned the job log in an unexpected format')
}

function statusOf(error: unknown): number | undefined {
  return typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    typeof error.status === 'number'
    ? error.status
    : undefined
}
