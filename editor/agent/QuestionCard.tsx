import React, { useEffect, useMemo, useState } from 'react'
import { AgentQuestion, AgentQuestionAnswer, AgentQuestionRequest } from '../../shared/agentTypes'
import { buildQuestionAnswers, emptyDrafts, QuestionDraft } from './questionAnswers'

/**
 * Question prompt for the head of the queue. The agent offered the options; the
 * user can pick one (or several for multiselect questions) or type their own
 * answer. "Serahkan ke AI" dismisses the form with a message so the agent continues
 * with its own choice instead of waiting forever.
 */
export const QuestionCard: React.FC<{
  request: AgentQuestionRequest
  position: number
  total: number
  onReply: (answers: AgentQuestionAnswer) => void
  onDelegate: () => void
}> = ({ request, position, total, onReply, onDelegate }) => {
  const [drafts, setDrafts] = useState<Record<string, QuestionDraft>>(() => emptyDrafts(request))
  const [submitted, setSubmitted] = useState(false)

  // A new form starts blank
  useEffect(() => {
    setDrafts(emptyDrafts(request))
    setSubmitted(false)
  }, [request.id])

  const { answers, unanswered } = useMemo(() => buildQuestionAnswers(request, drafts), [request, drafts])
  const missing = useMemo(() => new Set(unanswered), [unanswered])

  const setDraft = (key: string, update: (draft: QuestionDraft) => QuestionDraft) => {
    setDrafts((all) => ({ ...all, [key]: update(all[key] ?? { selected: [], custom: '' }) }))
  }

  const toggleOption = (question: AgentQuestion, value: string, checked: boolean) => {
    setDraft(question.key, (draft) => {
      if (question.multiple) {
        const selected = checked
          ? [...draft.selected.filter((v) => v !== value), value]
          : draft.selected.filter((v) => v !== value)
        return { ...draft, selected }
      }
      // Typing a custom answer wins over a stale selection
      return { selected: checked ? [value] : [], custom: '' }
    })
  }

  const setCustom = (question: AgentQuestion, value: string) => {
    setDraft(question.key, (draft) => ({
      // A single-choice question is either an option or a custom answer
      selected: question.multiple ? draft.selected : [],
      custom: value,
    }))
  }

  const handleSubmit = () => {
    setSubmitted(true)
    if (unanswered.length > 0) return
    onReply(answers)
  }

  return (
    <form
      aria-label="AI bertanya"
      onSubmit={(e) => {
        e.preventDefault()
        handleSubmit()
      }}
      className="m-2 p-3 bg-blue-500/10 border border-blue-500/40 rounded-lg flex flex-col gap-2.5 min-w-0 max-h-[70%] overflow-y-auto"
    >
      <div className="flex items-start gap-1.5 text-blue-300 font-semibold text-[11px] min-w-0">
        <span aria-hidden>❓</span>
        <span className="flex-1 min-w-0 [overflow-wrap:anywhere]">AI bertanya</span>
        {total > 1 && (
          <span className="shrink-0 px-1.5 rounded-full bg-blue-500/20 text-blue-200 font-normal" title={`${total} pertanyaan menunggu`}>
            {position} dari {total}
          </span>
        )}
      </div>

      {request.questions.map((question) => {
        const draft = drafts[question.key] ?? { selected: [], custom: '' }
        const inputName = `${request.id}-${question.key}`
        return (
          <div key={question.key} role="group" aria-label={question.header || question.question} className="flex flex-col gap-1.5 min-w-0">
            {question.header && (
              <div className="text-[11px] font-semibold text-blue-200 [overflow-wrap:anywhere]">{question.header}</div>
            )}
            <p className="text-[11px] leading-normal text-gray-200 whitespace-pre-wrap [overflow-wrap:anywhere]">{question.question}</p>

            {question.options.length > 0 && (
              <div className="flex flex-col gap-1">
                {question.options.map((option, index) => (
                  <label
                    key={`${option.value}:${index}`}
                    className={`flex items-start gap-2 rounded border px-2 py-1 cursor-pointer min-w-0 ${
                      draft.selected.includes(option.value)
                        ? 'border-blue-400/70 bg-blue-500/15'
                        : 'border-gray-700/80 bg-black/10 hover:border-blue-500/50'
                    }`}
                  >
                    <input
                      type={question.multiple ? 'checkbox' : 'radio'}
                      name={inputName}
                      value={option.value}
                      checked={draft.selected.includes(option.value)}
                      onChange={(e) => toggleOption(question, option.value, e.target.checked)}
                      className="mt-0.5 accent-blue-500 shrink-0"
                    />
                    <span className="flex-1 min-w-0">
                      <span className="block text-[11px] text-gray-100 [overflow-wrap:anywhere]">{option.label}</span>
                      {option.description && (
                        <span className="block text-[10px] leading-normal text-gray-400 [overflow-wrap:anywhere]">{option.description}</span>
                      )}
                    </span>
                  </label>
                ))}
              </div>
            )}

            {question.custom && (
              <input
                type="text"
                value={draft.custom}
                onChange={(e) => setCustom(question, e.target.value)}
                placeholder={question.options.length > 0 ? 'Atau tulis jawaban lain…' : 'Tulis jawaban…'}
                aria-label={`Jawaban lain untuk: ${question.question}`}
                className="w-full bg-black/20 border border-gray-700/80 focus:border-blue-500/70 rounded px-2 py-1 text-[11px] text-white placeholder-gray-500 focus:outline-none"
              />
            )}

            {submitted && missing.has(question.key) && (
              <div className="text-[10px] text-amber-300">Pilih opsi atau tulis jawaban untuk pertanyaan ini.</div>
            )}
          </div>
        )
      })}

      <div className="flex flex-wrap items-center justify-end gap-2 pt-0.5">
        <button
          type="button"
          onClick={onDelegate}
          title="AI akan melanjutkan dengan pilihan terbaiknya tanpa menunggu jawaban"
          className="px-2 py-1 bg-gray-600/30 hover:bg-gray-600/50 text-gray-200 rounded text-[11px]"
        >
          Serahkan ke AI
        </button>
        <button
          type="submit"
          className={`px-2 py-1 rounded text-[11px] font-medium ${
            unanswered.length === 0
              ? 'bg-blue-600 hover:bg-blue-500 text-white'
              : 'bg-blue-600/40 text-blue-100/70'
          }`}
        >
          Kirim jawaban
        </button>
      </div>
    </form>
  )
}
