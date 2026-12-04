import type { PRData, PRFile } from '../github/pull_requests.js'
import { SUMMARY_PROMPT } from './prompts/response.js'
import type { LLMClient } from './reviewer.js'

export interface PRSummary {
  overview: string
  changes: string[]
  reviewAreas: string[]
}

/**
 * How many files go into the prompt. A stopgap until the "Fit files into the
 * LLM limit" selection lands and replaces selectFiles().
 */
export const MAX_SUMMARY_FILES = 20

export function selectFiles(files: PRFile[]): PRFile[] {
  return files.slice(0, MAX_SUMMARY_FILES)
}

export function buildSummaryPrompt(pr: PRData): string {
  const files = selectFiles(pr.files)
  const skipped = pr.files.length - files.length

  const parts = [
    `TITLE: ${pr.title}`,
    'DESCRIPTION:',
    pr.description.trim() || '(no description)',
    `CHANGED_FILES (${pr.files.length} total):`
  ]

  for (const file of files) {
    parts.push(
      `--- ${file.filename} (${file.status}, +${file.additions} -${file.deletions})`
    )
    parts.push(file.patch ?? '(no patch available)')
  }

  if (skipped > 0) {
    parts.push(`(${skipped} more files not shown)`)
  }

  return parts.join('\n')
}

function stripCodeFences(raw: string): string {
  return raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim()
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

export function isPRSummary(value: unknown): value is PRSummary {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Record<string, unknown>
  return (
    typeof candidate.overview === 'string' &&
    candidate.overview.trim().length > 0 &&
    isStringArray(candidate.changes) &&
    isStringArray(candidate.reviewAreas)
  )
}

function parseSummary(raw: string): PRSummary | null {
  try {
    const parsed: unknown = JSON.parse(stripCodeFences(raw))
    return isPRSummary(parsed) ? parsed : null
  } catch {
    return null
  }
}

/**
 * Asks the LLM for a PR summary as { overview, changes, reviewAreas }. Asks
 * once more if the reply is not valid JSON in that shape. Throws if the
 * second reply is also bad, or if the LLM call itself fails, so the caller
 * can skip posting the summary.
 */
export async function summarizePR(
  pr: PRData,
  llmClient: LLMClient
): Promise<PRSummary> {
  const userPrompt = buildSummaryPrompt(pr)

  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await llmClient.complete(SUMMARY_PROMPT, userPrompt)
    const summary = parseSummary(reply)
    if (summary) return summary
  }

  throw new Error('LLM did not return a valid PR summary after 2 attempts')
}
