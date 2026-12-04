import type { FailureCategory } from '../ci/log_trimmer.js'
import type { ReviewFinding } from '../llm/reviewer.js'
import type { PRSummary } from '../llm/summarizer.js'

/**
 * Why CI failed, as the failure explanation step reports it. Only
 * `possibleCause` is required, so a partial explanation still renders.
 */
export interface FailureExplanation {
  failedStep?: string
  category?: FailureCategory
  /** What the log actually shows, kept apart from the guess below. */
  observed?: string
  possibleCause: string
  suggestions?: string[]
}

/** A changed file the bot did not send to the LLM, and why. */
export interface SkippedFile {
  path: string
  reason: string
}

/** Everything the bot found in one run. render() turns it into one comment. */
export interface BotReport {
  /** The `ci-result` input: success, failure, cancelled or skipped. */
  ciResult: string
  /** Null or missing when the summary is turned off or the LLM failed. */
  summary?: PRSummary | null
  /** Findings that are not posted as inline comments. */
  reviewNotes?: ReviewFinding[]
  /** Only rendered when CI failed. */
  failure?: FailureExplanation | null
  skippedFiles?: SkippedFile[]
}

/** GitHub rejects comments longer than this. */
export const GITHUB_COMMENT_LIMIT = 65_536

/**
 * Leaves room for the marker upsertComment adds and for characters that
 * count as two UTF-16 units.
 */
export const MAX_REPORT_LENGTH = 60_000

export const AI_NOTICE = 'AI-generated. Verify before acting on it.'

const FOOTER = `---\n<sub>${AI_NOTICE}</sub>`
const CUT_NOTE = '_Report cut to fit GitHub’s comment length limit._'

const CI_STATUS: Record<string, string> = {
  success: '✅ Passed',
  failure: '❌ Failed',
  cancelled: '⚪ Cancelled',
  skipped: '⏭️ Skipped'
}

const CATEGORY_LABEL: Record<FailureCategory, string> = {
  dependency: 'Dependency resolution',
  build: 'Build',
  test: 'Tests',
  lint: 'Lint',
  timeout: 'Timeout',
  unknown: 'Unknown'
}

/**
 * Turns the bot's results into the Markdown body of its PR comment. Empty
 * sections are left out, except the summary, which says why it is missing.
 */
export function render(report: BotReport): string {
  const sections = [
    '## 🤖 CI/CD Bot report',
    renderStatus(report.ciResult),
    renderSummary(report.summary),
    renderReviewNotes(report.reviewNotes),
    report.ciResult === 'failure' ? renderFailure(report.failure) : '',
    renderSkippedFiles(report.skippedFiles)
  ].filter((section) => section.length > 0)

  return fitToLimit(sections.join('\n\n'))
}

function renderStatus(ciResult: string): string {
  const status = CI_STATUS[ciResult] ?? `❔ ${text(ciResult) || 'Unknown'}`
  return `**CI status:** ${status}`
}

function renderSummary(summary: PRSummary | null | undefined): string {
  if (!summary) {
    return '### Summary\n\n_No summary this run._'
  }

  const parts = ['### Summary', text(summary.overview)]
  if (summary.changes.length > 0) {
    parts.push(`**Changes**\n\n${bulletList(summary.changes)}`)
  }
  if (summary.reviewAreas.length > 0) {
    parts.push(
      details(
        `Suggested review areas (${summary.reviewAreas.length})`,
        bulletList(summary.reviewAreas)
      )
    )
  }
  return parts.join('\n\n')
}

function renderReviewNotes(notes: ReviewFinding[] | undefined): string {
  if (!notes || notes.length === 0) return ''

  const lines = notes.map(
    (note) =>
      `- **${note.severity}** ${code(`${note.path}:${note.line}`)}: ${text(note.message)}`
  )
  const label = notes.length === 1 ? '1 note' : `${notes.length} notes`
  return `### Review notes\n\n${details(label, lines.join('\n'))}`
}

function renderFailure(failure: FailureExplanation | null | undefined): string {
  if (!failure) {
    return (
      '### Failure explanation\n\n' +
      '_CI failed, but no explanation could be generated. Check the workflow logs._'
    )
  }

  const parts = ['### Failure explanation']
  if (failure.failedStep) {
    parts.push(`**Failed step:** ${text(failure.failedStep)}`)
  }
  if (failure.category) {
    parts.push(
      `**Error category:** ${CATEGORY_LABEL[failure.category] ?? 'Unknown'}`
    )
  }
  if (failure.observed) {
    parts.push(`**What the log shows:** ${text(failure.observed)}`)
  }
  parts.push(`**Possible cause:** ${text(failure.possibleCause)}`)
  if (failure.suggestions && failure.suggestions.length > 0) {
    parts.push(
      details('Suggested investigation', bulletList(failure.suggestions))
    )
  }
  return parts.join('\n\n')
}

function renderSkippedFiles(files: SkippedFile[] | undefined): string {
  if (!files || files.length === 0) return ''

  const lines = files.map(
    (file) => `- ${code(file.path)}: ${text(file.reason)}`
  )
  const label =
    files.length === 1
      ? '1 file not sent to the LLM'
      : `${files.length} files not sent to the LLM`
  return `### Skipped files\n\n${details(label, lines.join('\n'))}`
}

/**
 * Cuts the body so body + footer stays under MAX_REPORT_LENGTH, closing any
 * <details> block the cut left open so the rest of the PR page renders.
 */
function fitToLimit(body: string): string {
  if (body.length + FOOTER.length + 2 <= MAX_REPORT_LENGTH) {
    return `${body}\n\n${FOOTER}`
  }

  // Room for the note, the footer, a closing tag and the joining newlines.
  const room = MAX_REPORT_LENGTH - CUT_NOTE.length - FOOTER.length - 32
  let cut = body.slice(0, room)
  const lastNewline = cut.lastIndexOf('\n')
  if (lastNewline > 0) cut = cut.slice(0, lastNewline)

  const opened = (cut.match(/<details>/g) ?? []).length
  const closed = (cut.match(/<\/details>/g) ?? []).length
  if (opened > closed) cut += '\n\n</details>'

  return `${cut}\n\n${CUT_NOTE}\n\n${FOOTER}`
}

function details(summary: string, content: string): string {
  return `<details>\n<summary>${summary}</summary>\n\n${content}\n\n</details>`
}

function bulletList(items: string[]): string {
  return items.map((item) => `- ${text(item)}`).join('\n')
}

/**
 * Makes LLM or PR text safe to drop into one line of the comment: no line
 * breaks, and no raw HTML that could close a <details> block or fake the
 * bot's hidden marker.
 */
function text(value: string): string {
  return value
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\B@(?=\w)/g, '@&#8203;')
    .replace(/^([#*+-])/, '\\$1')
}

/** Inline code, with backticks removed so the span cannot be broken out of. */
function code(value: string): string {
  return `\`${value.replace(/`/g, '').replace(/\s+/g, ' ').trim()}\``
}
