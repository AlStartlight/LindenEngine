import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { AgentHost } from '../../electron/agent/AgentHost'
import { questionRequestFromForm } from '../../electron/agent/questionForms'
import { buildQuestionAnswers, emptyDrafts } from '../../editor/agent/questionAnswers'
import { useAgentStore } from '../../editor/agent/agentStore'
import type { AgentEvent, AgentQuestionRequest } from '../../shared/agentTypes'

const form = (overrides: Record<string, any> = {}) => ({
  id: 'form_1',
  sessionID: 'ses_q',
  title: 'Questions',
  metadata: { kind: 'question' },
  fields: [
    {
      key: 'q0',
      title: 'Color',
      description: 'Which color should the car be?',
      type: 'string',
      options: [
        { value: 'Blue', label: 'Blue', description: 'Cool and classic' },
        { value: 'Red', label: 'Red' },
      ],
      custom: true,
    },
  ],
  ...overrides,
})

const request = (id: string, sessionId = 's1'): AgentQuestionRequest => ({
  id,
  sessionId,
  title: 'Questions',
  questions: [
    {
      key: 'q0',
      header: 'Color',
      question: 'Which color?',
      options: [
        { label: 'Blue', value: 'Blue' },
        { label: 'Red', value: 'Red' },
      ],
      multiple: false,
      custom: true,
      required: true,
    },
  ],
  timestamp: 0,
})

describe('questionRequestFromForm', () => {
  it('maps the question tool form to options, header, question text and custom answers', () => {
    const mapped = questionRequestFromForm(form())!
    expect(mapped).toMatchObject({
      id: 'form_1',
      sessionId: 'ses_q',
      title: 'Questions',
      questions: [
        {
          key: 'q0',
          header: 'Color',
          question: 'Which color should the car be?',
          options: [
            { value: 'Blue', label: 'Blue', description: 'Cool and classic' },
            { value: 'Red', label: 'Red' },
          ],
          multiple: false,
          custom: true,
        },
      ],
    })
  })

  it('maps multiselect questions and lets them be answered with custom text', () => {
    const mapped = questionRequestFromForm(
      form({
        fields: [
          {
            key: 'q0',
            title: 'Features',
            description: 'Pick all that apply',
            type: 'multiselect',
            options: [{ value: 'Sound', label: 'Sound' }],
          },
        ],
      })
    )!
    expect(mapped.questions[0]).toMatchObject({ multiple: true, custom: true, required: true })
  })

  it('only treats metadata.kind "question" forms as questions', () => {
    expect(questionRequestFromForm(form({ metadata: { kind: 'mcp-elicitation' } }))).toBeNull()
    expect(questionRequestFromForm(form({ metadata: undefined }))).toBeNull()
    expect(questionRequestFromForm(null)).toBeNull()
  })

  it('uses the title as the question text when there is no description and drops unsupported fields', () => {
    const mapped = questionRequestFromForm(
      form({
        fields: [
          { key: 'q0', title: 'Which engine?', type: 'string' },
          { key: 'q1', title: 'Count', type: 'number' },
        ],
      })
    )!
    expect(mapped.questions).toHaveLength(1)
    expect(mapped.questions[0]).toMatchObject({
      question: 'Which engine?',
      options: [],
      custom: true,
    })
    expect(mapped.questions[0].header).toBeUndefined()
  })
})

describe('buildQuestionAnswers', () => {
  const withQuestions = (questions: AgentQuestionRequest['questions']): AgentQuestionRequest => ({
    ...request('f'),
    questions,
  })

  it('answers a single-choice question with the selected option', () => {
    const req = request('f')
    const drafts = emptyDrafts(req)
    drafts.q0.selected = ['Blue']
    expect(buildQuestionAnswers(req, drafts)).toEqual({ answers: { q0: 'Blue' }, unanswered: [] })
  })

  it('answers a single-choice question with custom text', () => {
    const req = request('f')
    const drafts = emptyDrafts(req)
    drafts.q0.custom = '  Purple  '
    expect(buildQuestionAnswers(req, drafts)).toEqual({ answers: { q0: 'Purple' }, unanswered: [] })
  })

  it('combines selected options and custom text for multiselect questions', () => {
    const req = withQuestions([
      {
        key: 'q0',
        question: 'Features',
        options: [
          { label: 'Sound', value: 'Sound' },
          { label: 'Music', value: 'Music' },
        ],
        multiple: true,
        custom: true,
        required: true,
      },
    ])
    const drafts = emptyDrafts(req)
    drafts.q0.selected = ['Sound']
    drafts.q0.custom = 'Haptics'
    expect(buildQuestionAnswers(req, drafts).answers).toEqual({ q0: ['Sound', 'Haptics'] })
  })

  it('reports required questions left empty and leaves optional ones unanswered', () => {
    const req = withQuestions([
      { ...request('f').questions[0], key: 'q0', required: true },
      { ...request('f').questions[0], key: 'q1', required: false },
    ])
    expect(buildQuestionAnswers(req, emptyDrafts(req))).toEqual({ answers: {}, unanswered: ['q0'] })
  })
})

describe('AgentHost question routing', () => {
  let host: AgentHost
  let events: AgentEvent[]
  let counter = 0
  let sessionId: string

  const created = (extra: Record<string, any> = {}) =>
    host.handleEvent({
      type: 'form.created',
      data: { form: form({ sessionID: sessionId, ...extra }) },
    })

  beforeEach(async () => {
    host = AgentHost.getInstance()
    ;(host as any).client = null
    ;(host as any).activeSessionId = null
    ;(host as any).pendingQuestions.clear()
    sessionId = `ses_q_${++counter}`
    ;(host as any).tracker.watch(sessionId)
    events = []
    host.setEventSender((e) => events.push(e))
    await host.setAutoApprove(false)
  })

  afterEach(async () => {
    await host.setAutoApprove(false)
    ;(host as any).pendingQuestions.clear()
  })

  it('surfaces question forms for watched sessions, including while auto-approve is on', async () => {
    await host.setAutoApprove(true)
    created()
    expect(events.at(-1)).toMatchObject({
      type: 'question_requested',
      sessionId,
      data: { id: 'form_1', sessionId },
    })
  })

  it('ignores non-question forms and sessions the panel is not watching', () => {
    created({ metadata: { kind: 'mcp-elicitation' } })
    created({ sessionID: 'not-watched' })
    expect(events).toHaveLength(0)
  })

  it('replays question forms still pending on OpenCode after a missed event', async () => {
    const list = vi.fn().mockResolvedValue([form({ sessionID: sessionId })])
    ;(host as any).client = { session: { form: { list } } }

    await (host as any).syncPendingQuestions(sessionId)
    expect(events.at(-1)).toMatchObject({ type: 'question_requested', sessionId, data: { id: 'form_1' } })
    expect((host as any).pendingQuestions.has('form_1')).toBe(true)
  })

  it('announces a resolved form once when OpenCode replies or cancels it', () => {
    created()
    host.handleEvent({ type: 'form.replied', data: { id: 'form_1', sessionID: sessionId } })
    host.handleEvent({ type: 'form.cancelled', data: { id: 'form_1', sessionID: sessionId } })
    expect(events.filter((e) => e.type === 'question_resolved')).toEqual([
      { type: 'question_resolved', sessionId, data: { id: 'form_1' } },
    ])
  })

  it('replies through the form API with the selected and custom answers', async () => {
    const reply = vi.fn().mockResolvedValue(undefined)
    ;(host as any).client = { session: { form: { reply } } }
    created()

    await host.replyQuestion('form_1', { q0: 'Purple' }, sessionId)

    expect(reply).toHaveBeenCalledWith({
      sessionID: sessionId,
      formID: 'form_1',
      answer: { q0: 'Purple' },
    })
    expect(events.filter((e) => e.type === 'question_resolved')).toHaveLength(1)
  })

  it('hands the decision back to the agent by cancelling the form with a message', async () => {
    const cancel = vi.fn().mockResolvedValue(undefined)
    ;(host as any).client = { session: { form: { cancel } } }
    created()

    await host.cancelQuestion('form_1', sessionId, 'Putuskan sendiri')

    expect(cancel).toHaveBeenCalledWith({
      sessionID: sessionId,
      formID: 'form_1',
      message: 'Putuskan sendiri',
    })
    expect(events.filter((e) => e.type === 'question_resolved')).toHaveLength(1)
  })
})

describe('question queue', () => {
  const emit = (event: any) => useAgentStore.getState().handleEvent(event)
  const ids = () => useAgentStore.getState().questionQueue.map((r) => r.id)

  beforeEach(() => useAgentStore.setState({ questionQueue: [], autoApprove: false, error: null }))

  it('queues questions in arrival order without duplicates, even with auto-approve on', () => {
    useAgentStore.setState({ autoApprove: true })
    emit({ type: 'question_requested', data: request('q1') })
    emit({ type: 'question_requested', data: request('q2') })
    emit({ type: 'question_requested', data: request('q1') })
    expect(ids()).toEqual(['q1', 'q2'])
  })

  it('keeps pending questions when auto-approve is switched on', async () => {
    emit({ type: 'question_requested', data: request('q1') })
    await useAgentStore.getState().setAutoApprove(true)
    expect(ids()).toEqual(['q1'])
  })

  it('drops questions that were resolved or belong to a finished turn', () => {
    emit({ type: 'question_requested', data: request('q1') })
    emit({ type: 'question_requested', data: request('q2') })
    emit({ type: 'question_requested', data: request('q3', 's2') })
    emit({ type: 'question_resolved', data: { id: 'q1' } })
    expect(ids()).toEqual(['q2', 'q3'])
    emit({ type: 'turn_ended', sessionId: 's1', turnId: 't', seq: 9, data: { phase: 'failed', endedAt: 0 } })
    expect(ids()).toEqual(['q3'])
  })

  it('answers the head first, then shows the next question', async () => {
    emit({ type: 'question_requested', data: request('q1') })
    emit({ type: 'question_requested', data: request('q2') })
    await useAgentStore.getState().replyQuestion({ q0: 'Blue' })
    expect(ids()).toEqual(['q2'])
  })

  it('delegates the head question back to the agent', async () => {
    emit({ type: 'question_requested', data: request('q1') })
    emit({ type: 'question_requested', data: request('q2') })
    await useAgentStore.getState().delegateQuestion()
    expect(ids()).toEqual(['q2'])
  })
})
