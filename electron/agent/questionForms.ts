import type { AgentQuestion, AgentQuestionOption, AgentQuestionRequest } from '../../shared/agentTypes'

/**
 * OpenCode v2 routes the question tool through a form: the form carries
 * `metadata.kind = "question"`, one field per question (key q0, q1, ...), the
 * question header as the field title and the question text as its description.
 * Question fields are either a single string with options or a multiselect, and
 * both always allow a custom answer.
 *
 * Other kinds of forms use the same `form.created` event (e.g. MCP
 * elicitation), so only forms stamped as questions are surfaced to the panel.
 */
export function questionRequestFromForm(form: any): AgentQuestionRequest | null {
  if (!form || typeof form !== 'object') return null
  if (form.metadata?.kind !== 'question') return null
  if (typeof form.id !== 'string' || typeof form.sessionID !== 'string') return null
  if (!Array.isArray(form.fields)) return null

  const questions: AgentQuestion[] = []
  for (const field of form.fields) {
    if (!field || typeof field.key !== 'string') continue
    // The question tool only emits string (single) and multiselect fields
    if (field.type !== 'string' && field.type !== 'multiselect') continue

    const title = typeof field.title === 'string' ? field.title.trim() : ''
    const description = typeof field.description === 'string' ? field.description.trim() : ''
    const key = field.key
    const options: AgentQuestionOption[] = (Array.isArray(field.options) ? field.options : [])
      .filter((option: any) => option && (typeof option.label === 'string' || typeof option.value === 'string'))
      .map((option: any): AgentQuestionOption => {
        const label = String(option.label ?? option.value)
        const value = String(option.value ?? option.label)
        return typeof option.description === 'string' && option.description
          ? { label, value, description: option.description }
          : { label, value }
      })

    questions.push({
      key,
      // Show the header separately only when there is a description to show below it
      ...(description && title ? { header: title } : {}),
      question: description || title || key,
      options,
      multiple: field.type === 'multiselect',
      // An optionless field would be impossible to answer without a text input
      custom: field.custom !== false || options.length === 0,
      required: field.required !== false,
    })
  }

  if (questions.length === 0) return null
  return {
    id: form.id,
    sessionId: form.sessionID,
    title: typeof form.title === 'string' && form.title.trim() ? form.title.trim() : 'Questions',
    questions,
    timestamp: Date.now(),
  }
}
