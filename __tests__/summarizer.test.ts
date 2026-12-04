import { describe, it, expect, jest } from '@jest/globals'
import { FakeLLM } from '../__fixtures__/llm.ts'
import type { PRData, PRFile } from '../src/github/pull_requests.ts'
import {
  MAX_SUMMARY_FILES,
  buildSummaryPrompt,
  isPRSummary,
  summarizePR
} from '../src/llm/summarizer.ts'
import { SUMMARY_PROMPT } from '../src/llm/prompts/response.ts'

function makeFile(filename: string, patch?: string): PRFile {
  return {
    filename,
    status: 'modified',
    additions: 3,
    deletions: 1,
    changes: 4,
    hasPatch: Boolean(patch),
    patch
  }
}

function makePR(files: PRFile[], description = 'Adds usage tracking'): PRData {
  return {
    title: 'Add API usage tracking',
    description,
    author: 'someone',
    baseSha: 'base',
    headSha: 'head',
    files
  }
}

const validSummary = {
  overview: 'Adds an endpoint that records token usage.',
  changes: ['New REST endpoint in src/api/usage.ts', 'Adds unit tests'],
  reviewAreas: ['Input validation on the new endpoint']
}

describe('summarizer.ts', () => {
  it('returns the parsed summary when the LLM replies with valid JSON', async () => {
    const llm = new FakeLLM()
    llm.setReply(JSON.stringify(validSummary))

    const summary = await summarizePR(
      makePR([makeFile('src/api/usage.ts', '1 | +export {}')]),
      llm
    )

    expect(summary).toEqual(validSummary)
  })

  it('sends SUMMARY_PROMPT plus the title, description and patches', async () => {
    const llm = new FakeLLM()
    llm.setReply(JSON.stringify(validSummary))
    const completeSpy = jest.spyOn(llm, 'complete')

    await summarizePR(
      makePR([makeFile('src/api/usage.ts', '12 | +const x = 1')]),
      llm
    )

    const [systemPrompt, userPrompt] = completeSpy.mock.calls[0]
    expect(systemPrompt).toBe(SUMMARY_PROMPT)
    expect(userPrompt).toContain('TITLE: Add API usage tracking')
    expect(userPrompt).toContain('Adds usage tracking')
    expect(userPrompt).toContain('src/api/usage.ts (modified, +3 -1)')
    expect(userPrompt).toContain('12 | +const x = 1')
  })

  it('accepts JSON wrapped in ```json fences', async () => {
    const llm = new FakeLLM()
    llm.setReply('```json\n' + JSON.stringify(validSummary) + '\n```')

    const summary = await summarizePR(makePR([makeFile('a.ts')]), llm)

    expect(summary).toEqual(validSummary)
  })

  it('asks again once when the first reply is not valid JSON', async () => {
    const llm = new FakeLLM()
    const completeSpy = jest
      .spyOn(llm, 'complete')
      .mockResolvedValueOnce('Sure! Here is a summary...')
      .mockResolvedValueOnce(JSON.stringify(validSummary))

    const summary = await summarizePR(makePR([makeFile('a.ts')]), llm)

    expect(summary).toEqual(validSummary)
    expect(completeSpy).toHaveBeenCalledTimes(2)
  })

  it('throws after two replies with the wrong shape', async () => {
    const llm = new FakeLLM()
    llm.setReply(JSON.stringify({ overview: 'ok', changes: 'not an array' }))
    const completeSpy = jest.spyOn(llm, 'complete')

    await expect(summarizePR(makePR([makeFile('a.ts')]), llm)).rejects.toThrow(
      'valid PR summary'
    )
    expect(completeSpy).toHaveBeenCalledTimes(2)
  })

  it('only sends the first MAX_SUMMARY_FILES files and says how many were left out', () => {
    const files = Array.from({ length: MAX_SUMMARY_FILES + 5 }, (_, i) =>
      makeFile(`file${i}.ts`)
    )

    const prompt = buildSummaryPrompt(makePR(files))

    expect(prompt).toContain(`CHANGED_FILES (${MAX_SUMMARY_FILES + 5} total)`)
    expect(prompt).toContain(`file${MAX_SUMMARY_FILES - 1}.ts`)
    expect(prompt).not.toContain(`file${MAX_SUMMARY_FILES}.ts`)
    expect(prompt).toContain('(5 more files not shown)')
  })

  it('marks an empty description and files without a patch', () => {
    const prompt = buildSummaryPrompt(makePR([makeFile('logo.png')], '   '))

    expect(prompt).toContain('(no description)')
    expect(prompt).toContain('(no patch available)')
  })

  it('isPRSummary rejects an empty overview and non-string items', () => {
    expect(isPRSummary(validSummary)).toBe(true)
    expect(isPRSummary({ ...validSummary, overview: '  ' })).toBe(false)
    expect(isPRSummary({ ...validSummary, reviewAreas: [1] })).toBe(false)
    expect(isPRSummary(null)).toBe(false)
  })
})
