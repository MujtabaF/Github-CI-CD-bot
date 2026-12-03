/**
 * Unit tests for src/ci/step_log.ts
 */
import { jest } from '@jest/globals'
import * as core from '../__fixtures__/core.js'
import { createFakeOctokit } from '../__fixtures__/octokit.js'
import type { FailedStep } from '../src/ci/build_analyzer.js'

const octokit = createFakeOctokit()
const downloadLogs = octokit.rest.actions.downloadJobLogsForWorkflowRun

const context = { repo: { owner: 'sfuosdev', repo: 'sandbox' } }
const getOctokit = jest.fn<() => typeof octokit>()
const trimLog =
  jest.fn<(log: string) => { trimmed: string; category: string }>()

jest.unstable_mockModule('@actions/core', () => core)
jest.unstable_mockModule('@actions/github', () => ({ context, getOctokit }))
jest.unstable_mockModule('../src/ci/log_trimmer.js', () => ({ trimLog }))

const { extractStepLog, getFailedStepLog, getTrimmedStepLog } =
  await import('../src/ci/step_log.js')

// A small job log. The failed step runs from 20:01:12 to 20:01:13. The line
// "expect(received)..." has no timestamp, like the rest of a multi-line message.
const log = [
  '2026-11-27T20:01:10.1000000Z ##[group]Run setup',
  '2026-11-27T20:01:11.2000000Z setting up',
  '2026-11-27T20:01:12.3000000Z ##[group]Run npm test',
  '2026-11-27T20:01:12.9000000Z FAIL src/a.test.ts',
  '    expect(received).toBe(expected)',
  '2026-11-27T20:01:13.4000000Z npm ERR! Test failed',
  '2026-11-27T20:01:14.0000000Z ##[group]Post job cleanup'
].join('\n')

const START = '2026-11-27T20:01:12Z'
const END = '2026-11-27T20:01:13Z'

const failedStep: FailedStep = {
  jobId: 101,
  jobName: 'ci',
  stepName: 'Run tests',
  stepNumber: 2,
  startedAt: START,
  completedAt: END
}

describe('extractStepLog', () => {
  it('keeps only the lines from the failed step', () => {
    expect(extractStepLog(log, START, END)).toBe(
      [
        '2026-11-27T20:01:12.3000000Z ##[group]Run npm test',
        '2026-11-27T20:01:12.9000000Z FAIL src/a.test.ts',
        '    expect(received).toBe(expected)',
        '2026-11-27T20:01:13.4000000Z npm ERR! Test failed'
      ].join('\n')
    )
  })

  it('keeps lines stamped in the first and last second of the step', () => {
    const result = extractStepLog(log, START, START)

    expect(result).toContain('Run npm test')
    expect(result).not.toContain('npm ERR!')
  })

  it('keeps a line without a timestamp with the line before it', () => {
    expect(extractStepLog(log, START, END)).toContain('expect(received)')
    expect(
      extractStepLog(log, '2026-11-27T20:01:10Z', '2026-11-27T20:01:11Z')
    ).not.toContain('expect(received)')
  })

  it('returns an empty string when no line is in the time range', () => {
    expect(
      extractStepLog(log, '2026-11-27T21:00:00Z', '2026-11-27T21:00:05Z')
    ).toBe('')
  })

  it('returns the whole log when GitHub gave no step times', () => {
    expect(extractStepLog(log, null, null)).toBe(log)
    expect(extractStepLog(log, START, null)).toBe(log)
  })

  it('ignores a BOM at the start of the log', () => {
    const withBom = `\uFEFF${log}`

    expect(extractStepLog(withBom, '2026-11-27T20:01:10Z', END)).toContain(
      'Run setup'
    )
  })
})

describe('getFailedStepLog', () => {
  beforeEach(() => {
    core.getInput.mockReturnValue('fake-token')
    getOctokit.mockReturnValue(octokit)
    downloadLogs.mockResolvedValue({ data: log } as never)
  })

  afterEach(() => {
    jest.resetAllMocks()
  })

  it('downloads the failed job log and cuts out the failed step', async () => {
    const result = await getFailedStepLog(failedStep)

    expect(downloadLogs).toHaveBeenCalledWith({
      owner: 'sfuosdev',
      repo: 'sandbox',
      job_id: 101
    })
    expect(result).toBe(extractStepLog(log, START, END))
  })

  it('accepts a log that arrives as bytes', async () => {
    downloadLogs.mockResolvedValue({
      data: new TextEncoder().encode(log).buffer
    } as never)

    await expect(getFailedStepLog(failedStep)).resolves.toBe(
      extractStepLog(log, START, END)
    )
  })

  it.each([403, 404, 410])(
    'warns and returns null on HTTP %i',
    async (status) => {
      downloadLogs.mockRejectedValue(
        Object.assign(new Error('nope'), { status })
      )

      await expect(getFailedStepLog(failedStep)).resolves.toBeNull()
      expect(core.warning).toHaveBeenCalledWith(
        expect.stringContaining(String(status))
      )
    }
  )

  it('rethrows other errors', async () => {
    downloadLogs.mockRejectedValue(
      Object.assign(new Error('Server error'), { status: 500 })
    )

    await expect(getFailedStepLog(failedStep)).rejects.toThrow('Server error')
  })

  it('throws a clear error for an unexpected log format', async () => {
    downloadLogs.mockResolvedValue({ data: { surprise: true } } as never)

    await expect(getFailedStepLog(failedStep)).rejects.toThrow(
      'unexpected format'
    )
  })
})

describe('getTrimmedStepLog', () => {
  beforeEach(() => {
    core.getInput.mockReturnValue('fake-token')
    getOctokit.mockReturnValue(octokit)
    downloadLogs.mockResolvedValue({ data: log } as never)
    trimLog.mockReturnValue({ trimmed: 'short', category: 'test' })
  })

  afterEach(() => {
    jest.resetAllMocks()
  })

  it('passes the failed step lines to the log trimmer', async () => {
    const result = await getTrimmedStepLog(failedStep)

    expect(trimLog).toHaveBeenCalledWith(extractStepLog(log, START, END))
    expect(result).toEqual({ trimmed: 'short', category: 'test' })
  })

  it('returns null and skips the trimmer when the log is unavailable', async () => {
    downloadLogs.mockRejectedValue(
      Object.assign(new Error('gone'), { status: 410 })
    )

    await expect(getTrimmedStepLog(failedStep)).resolves.toBeNull()
    expect(trimLog).not.toHaveBeenCalled()
  })
})
