import type { AgentQuestionAnswer, AgentQuestionRequest } from '../../shared/agentTypes'

/** What the user picked / typed for one question in the card */
export interface QuestionDraft {
  selected: string[]
  custom: string
}

export function emptyDrafts(request: AgentQuestionRequest): Record<string, QuestionDraft> {
  return Object.fromEntries(request.questions.map((question) => [question.key, { selected: [], custom: '' }]))
}

/**
 * Turn the card draft into the answer object OpenCode's form API expects.
 * Single choice answers are strings, multiple choice answers are arrays;
 * a custom answer is the string itself (or one extra array item).
 */
export function buildQuestionAnswers(
  request: AgentQuestionRequest,
  drafts: Record<string, QuestionDraft>
): { answers: AgentQuestionAnswer; unanswered: string[] } {
  const answers: AgentQuestionAnswer = {}
  const unanswered: string[] = []

  for (const question of request.questions) {
    const draft = drafts[question.key] ?? { selected: [], custom: '' }
    const custom = draft.custom.trim()
    const selected = draft.selected.filter((value) => question.options.some((option) => option.value === value))

    if (question.multiple) {
      const values = [...selected]
      if (custom && !values.includes(custom)) values.push(custom)
      if (values.length === 0) {
        if (question.required) unanswered.push(question.key)
        continue
      }
      answers[question.key] = values
      continue
    }

    const value = custom || selected[0] || ''
    if (!value) {
      if (question.required) unanswered.push(question.key)
      continue
    }
    answers[question.key] = value
  }

  return { answers, unanswered }
}
