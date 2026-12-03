/**
 * Unit tests for src/ci/build_analyzer.ts
 */
import { jest } from '@jest/globals'
import * as core from '../__fixtures__/core.js'
import { createFakeOctokit } from '../__fixtures__/octokit.js'

const octokit = createFakeOctokit()
const listJobs = octokit.rest.actions.listJobsForWorkflowRun

const context = {
  repo: { owner: 'sfuosdev', repo: 'sandbox' },
  runId: 4242
}
const getOctokit = jest.fn<() => typeof octokit>()

jest.unstable_mockModule('@actions/core', () => core)
jest.unstable_mockModule('@actions/github', () => ({ context, getOctokit }))

const { findFailedStep, analyzeBuild } =
  await import('../src/ci/build_analyzer.js')

// A step that starts at second 10 + number and ends one second later.
const step = (name: string, number: number, conclusion: string) => ({
  name,
  number,
  conclusion,
  started_at: `2026-11-27T20:01:${10 + number}Z`,
  completed_at: `2026-11-27T20:01:${11 + number}Z`
})

const passingJob = {
  id: 100,
  name: 'lint',
  conclusion: 'success',
  steps: [step('Set up job', 1, 'success'), step('Run lint', 2, 'success')]
}

const failingCi = {
  id: 101,
  name: 'ci',
  conclusion: 'failure',
  steps: [
    step('Set up job', 1, 'success'),
    step('Run tests', 2, 'failure'),
    step('Upload report', 3, 'skipped')
  ]
}

describe('findFailedStep', () => {
  it('returns the failed step with its job and times', () => {
    expect(findFailedStep([failingCi])).toEqual({
      jobId: 101,
      jobName: 'ci',
      stepName: 'Run tests',
      stepNumber: 2,
      startedAt: '2026-11-27T20:01:12Z',
      completedAt: '2026-11-27T20:01:13Z'
    })
  })

  it('skips jobs that passed', () => {
    expect(findFailedStep([passingJob, failingCi])?.jobName).toBe('ci')
  })

  it('picks the first failed job when several failed', () => {
    const otherFailure = {
      id: 102,
      name: 'build',
      conclusion: 'failure',
      steps: [step('Compile', 1, 'failure')]
    }

    expect(findFailedStep([failingCi, otherFailure])?.jobName).toBe('ci')
  })

  it('picks the first failed step when several failed in one job', () => {
    const job = {
      id: 103,
      name: 'ci',
      conclusion: 'failure',
      steps: [step('Install', 1, 'failure'), step('Test', 2, 'failure')]
    }

    expect(findFailedStep([job])?.stepName).toBe('Install')
  })

  it('returns null when nothing failed', () => {
    expect(findFailedStep([passingJob])).toBeNull()
  })

  it('returns null when there are no jobs', () => {
    expect(findFailedStep([])).toBeNull()
  })

  it('returns null when a failed job lists no steps', () => {
    expect(
      findFailedStep([{ id: 104, name: 'ci', conclusion: 'failure' }])
    ).toBeNull()
  })

  it('leaves the times null when GitHub gives none', () => {
    const job = {
      id: 105,
      name: 'ci',
      conclusion: 'failure',
      steps: [{ name: 'Run tests', number: 1, conclusion: 'failure' }]
    }

    expect(findFailedStep([job])).toMatchObject({
      startedAt: null,
      completedAt: null
    })
  })
})

describe('analyzeBuild', () => {
  // The fake only needs the part of the response the code reads.
  const respondWith = (jobs: unknown[]) =>
    listJobs.mockResolvedValue({
      data: { total_count: jobs.length, jobs }
    } as never)

  beforeEach(() => {
    core.getInput.mockReturnValue('fake-token')
    getOctokit.mockReturnValue(octokit)
    respondWith([passingJob, failingCi])
  })

  afterEach(() => {
    jest.resetAllMocks()
  })

  it('does nothing when CI did not fail', async () => {
    await expect(analyzeBuild('success')).resolves.toBeNull()

    expect(getOctokit).not.toHaveBeenCalled()
    expect(listJobs).not.toHaveBeenCalled()
  })

  it('logs which job and step failed', async () => {
    const result = await analyzeBuild('failure')

    expect(result?.stepName).toBe('Run tests')
    expect(core.info).toHaveBeenCalledWith('Failed: job ci, step Run tests')
  })

  it('asks GitHub for the jobs of the current run', async () => {
    await analyzeBuild('failure')

    expect(listJobs).toHaveBeenCalledWith({
      owner: 'sfuosdev',
      repo: 'sandbox',
      run_id: 4242,
      per_page: 100
    })
  })

  it('returns null and says so when no step failed', async () => {
    respondWith([passingJob])

    await expect(analyzeBuild('failure')).resolves.toBeNull()
    expect(core.info).toHaveBeenCalledWith(
      expect.stringContaining('No failed step')
    )
  })

  it('rethrows errors from GitHub', async () => {
    listJobs.mockRejectedValue(new Error('Server error'))

    await expect(analyzeBuild('failure')).rejects.toThrow('Server error')
  })
})
