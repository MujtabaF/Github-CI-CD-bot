/**
 * Unit tests for src/github/render.ts
 */
import {
  AI_NOTICE,
  MAX_REPORT_LENGTH,
  render,
  type BotReport
} from '../src/github/render.js'

const summary = {
  overview: 'Adds token usage tracking to the API.',
  changes: [
    'New REST endpoint for usage records in `src/api/usage.ts`.',
    'Request validation for the new endpoint.'
  ],
  reviewAreas: ['Input validation', 'Error handling']
}

describe('render', () => {
  it('renders a passing PR', () => {
    const report: BotReport = {
      ciResult: 'success',
      summary,
      reviewNotes: [
        {
          path: 'src/api/usage.ts',
          line: 42,
          severity: 'medium',
          message: 'The limit is never checked for negative numbers.',
          confidence: 0.8
        }
      ],
      skippedFiles: [{ path: 'package-lock.json', reason: 'ignored path' }]
    }

    expect(render(report)).toMatchSnapshot()
  })

  it('renders a failing PR with a failure explanation', () => {
    const report: BotReport = {
      ciResult: 'failure',
      summary,
      failure: {
        failedStep: 'Install Dependencies',
        category: 'dependency',
        possibleCause:
          'A required package version may be unavailable or incompatible.',
        suggestions: [
          'Review the dependency lockfile.',
          'Reproduce the failure locally.'
        ]
      }
    }

    expect(render(report)).toMatchSnapshot()
  })

  it('renders a PR with no summary', () => {
    expect(render({ ciResult: 'success', summary: null })).toMatchSnapshot()
  })

  it('says so when CI failed but there is no explanation', () => {
    const body = render({ ciResult: 'failure' })

    expect(body).toContain('**CI status:** ❌ Failed')
    expect(body).toContain('no explanation could be generated')
  })

  it('leaves out the failure explanation when CI passed', () => {
    const body = render({
      ciResult: 'success',
      failure: { possibleCause: 'Should not show' }
    })

    expect(body).not.toContain('Failure explanation')
    expect(body).not.toContain('Should not show')
  })

  it('shows an unknown CI result as is', () => {
    expect(render({ ciResult: 'neutral' })).toContain(
      '**CI status:** ❔ neutral'
    )
  })

  it('always ends with the AI notice', () => {
    expect(render({ ciResult: 'cancelled' })).toMatch(
      new RegExp(`${AI_NOTICE.replace('.', '\\.')}</sub>$`)
    )
  })

  it('escapes HTML in LLM text so it cannot break the layout', () => {
    const body = render({
      ciResult: 'success',
      summary: {
        overview: 'Sneaky </details><!-- ci-cd-bot -->\nnew line',
        changes: [],
        reviewAreas: []
      }
    })

    expect(body).toContain(
      'Sneaky &lt;/details&gt;&lt;!-- ci-cd-bot --&gt; new line'
    )
    expect(body).not.toContain('<!-- ci-cd-bot -->')
  })

  it('cuts a huge report under the limit and closes open blocks', () => {
    const reviewNotes = Array.from({ length: 2000 }, (_, i) => ({
      path: `src/file${i}.ts`,
      line: i + 1,
      severity: 'low' as const,
      message: 'x'.repeat(100),
      confidence: 0.9
    }))

    const body = render({ ciResult: 'success', summary, reviewNotes })

    expect(body.length).toBeLessThanOrEqual(MAX_REPORT_LENGTH)
    expect(body).toContain('Report cut to fit')
    expect(body.endsWith(`<sub>${AI_NOTICE}</sub>`)).toBe(true)
    expect((body.match(/<details>/g) ?? []).length).toBe(
      (body.match(/<\/details>/g) ?? []).length
    )
  })

  it('does not let LLM text mention people', () => {
    const body = render({
      ciResult: 'success',
      summary: { overview: 'Thanks @octocat', changes: [], reviewAreas: [] }
    })

    expect(body).toContain('Thanks @&#8203;octocat')
    expect(body).not.toContain('@octocat')
  })

  it('does not let LLM text start a heading', () => {
    const body = render({
      ciResult: 'success',
      summary: { overview: '## Looks great', changes: [], reviewAreas: [] }
    })

    expect(body).toContain('\\## Looks great')
  })

  it('shows an unknown failure category as Unknown', () => {
    const body = render({
      ciResult: 'failure',
      failure: {
        possibleCause: 'x',
        category: 'weird' as unknown as FailureCategory
      }
    })

    expect(body).toContain('**Error category:** Unknown')
  })
})
