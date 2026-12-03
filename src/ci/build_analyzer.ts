import * as core from '@actions/core'
import * as github from '@actions/github'

/** Where in the workflow run CI failed. */
export interface FailedStep {
  jobId: number
  jobName: string
  stepName: string
  stepNumber: number
  /** When the step started, e.g. 2026-11-27T20:01:12Z. Null if GitHub has none. */
  startedAt: string | null
  /** When the step ended. "Download the failed step's log" cuts the log with these. */
  completedAt: string | null
}

// Only the fields we read from GitHub's "list jobs" response. Keeping this
// small lets tests pass in tiny fake jobs.
interface StepLike {
  name: string
  number: number
  conclusion: string | null
  started_at?: string | null
  completed_at?: string | null
}

interface JobLike {
  id: number
  name: string
  conclusion: string | null
  steps?: StepLike[]
}

/**
 * Finds the first failed step in the first failed job. A pure function: it
 * takes the jobs GitHub returned and calls nothing, so it is easy to test.
 *
 * Returns null when no job has a failed step.
 */
export function findFailedStep(jobs: JobLike[]): FailedStep | null {
  for (const job of jobs) {
    if (job.conclusion !== 'failure') continue

    const step = job.steps?.find((s) => s.conclusion === 'failure')
    if (step) {
      return {
        jobId: job.id,
        jobName: job.name,
        stepName: step.name,
        stepNumber: step.number,
        startedAt: step.started_at ?? null,
        completedAt: step.completed_at ?? null
      }
    }
  }
  return null
}

/**
 * When CI failed, asks GitHub for the jobs in the current run and reports
 * which job and step failed.
 *
 * Does nothing unless ciResult is 'failure'.
 */
export async function analyzeBuild(
  ciResult: string
): Promise<FailedStep | null> {
  if (ciResult !== 'failure') return null

  const { owner, repo } = github.context.repo
  const octokit = github.getOctokit(core.getInput('github-token'))

  // 100 is the most GitHub returns per page. A run with more than 100 jobs
  // is rare, so this does not paginate.
  const { data } = await octokit.rest.actions.listJobsForWorkflowRun({
    owner,
    repo,
    run_id: github.context.runId,
    per_page: 100
  })

  const failed = findFailedStep(data.jobs)
  if (failed) {
    core.info(`Failed: job ${failed.jobName}, step ${failed.stepName}`)
  } else {
    core.info('No failed step found in this run')
  }
  return failed
}
