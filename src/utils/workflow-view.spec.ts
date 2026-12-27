import { describe, expect, it } from '@jest/globals';
import { Message, ToolCall } from '../types/interfaces';
import { buildWorkflowView, getLiveActivity, getWorkDoneLabel, getWorkflowAnswerText, getWorkflowGeneratedCards } from './workflow-view';

describe('workflow-view', () => {
  it('returns no steps for a plain answer', () => {
    const msg: Message = {
      id: 'a1',
      role: 'assistant',
      content: 'Hello world',
      timestamp: 1,
      workflowId: 'wf-1',
    };
    const view = buildWorkflowView([msg], [msg], { isLive: false, projectSourcesCount: 0 });
    expect(view.steps).toEqual([]);
    expect(view.answerText).toBe('Hello world');
    expect(view.answerParts).toEqual([{ type: 'text', content: 'Hello world' }]);
    expect(getWorkDoneLabel(view, msg)).toBe('');
  });

  it('splits thinking into a step and keeps text as the answer', () => {
    const msg: Message = {
      id: 'a1',
      role: 'assistant',
      content: 'Final answer',
      timestamp: 1,
      workflowId: 'wf-1',
      workDurationMs: 7_200,
      parts: [
        { type: 'thinking', content: 'Let me reason', durationMs: 4_100 },
        { type: 'text', content: 'Final answer' },
      ],
    };
    const view = buildWorkflowView([msg], [msg], { isLive: false, projectSourcesCount: 0 });
    expect(view.steps).toEqual([
      { kind: 'thinking', key: 'a1:0', content: 'Let me reason', durationMs: 4_100, live: false },
    ]);
    expect(view.answerText).toBe('Final answer');
    expect(view.thinkingDurationMs).toBe(4_100);
    expect(view.hasToolOrTextSteps).toBe(false);
    expect(getWorkDoneLabel(view, msg)).toBe('Thought for 4s');
  });

  it('moves preamble text and tool calls across rounds into steps and preserves call identity', () => {
    const execCall: ToolCall = { function: { name: 'execute_code', arguments: { language: 'python', code: 'print(1)' } } };
    const round1: Message = {
      id: 'a1',
      role: 'assistant',
      content: 'Let me run it',
      timestamp: 1,
      workflowId: 'wf-1',
      tool_calls: [execCall],
      parts: [
        { type: 'thinking', content: 'Need python', durationMs: 3_000 },
        { type: 'text', content: 'Let me run it' },
        { type: 'tool_call', call: execCall },
      ],
    };
    const toolMsg: Message = {
      id: 't1',
      role: 'tool',
      name: 'execute_code',
      content: JSON.stringify({ language: 'python', stdout: '1\n', stderr: '', exit_code: 0, success: true, duration_ms: 40, running: false }),
      timestamp: 2,
      workflowId: 'wf-1',
    };
    const round2: Message = {
      id: 'a2',
      role: 'assistant',
      content: 'The output is 1.',
      timestamp: 3,
      workflowId: 'wf-1',
      workDurationMs: 18_200,
      parts: [
        { type: 'thinking', content: 'Check output', durationMs: 2_000 },
        { type: 'text', content: 'The output is 1.' },
      ],
    };
    const history = [round1, toolMsg, round2];
    const view = buildWorkflowView(history, history, { isLive: false, projectSourcesCount: 0 });

    expect(view.steps.map(step => step.kind)).toEqual(['thinking', 'text', 'tool', 'thinking']);
    const toolStep = view.steps[2];
    if (toolStep.kind !== 'tool') throw new Error('Expected tool step');
    expect(toolStep.call).toBe(execCall);
    expect(toolStep.state).toBe('done');
    expect(view.answerText).toBe('The output is 1.');
    expect(getWorkflowAnswerText(history)).toBe('The output is 1.');
    expect(getWorkDoneLabel(view, round2)).toBe('Worked for 18s');
  });

  it('moves streamed answer text into steps when a tool_call arrives', () => {
    const searchCall: ToolCall = { function: { name: 'search_web', arguments: { query: 'weather' } } };
    const beforeCall: Message = {
      id: 'a1',
      role: 'assistant',
      content: 'Checking now',
      timestamp: 1,
      workflowId: 'wf-1',
      parts: [{ type: 'text', content: 'Checking now' }],
    };
    const viewBefore = buildWorkflowView([beforeCall], [beforeCall], { isLive: true, projectSourcesCount: 0 });
    expect(viewBefore.steps).toEqual([]);
    expect(viewBefore.answerText).toBe('Checking now');
    expect(getLiveActivity(viewBefore, beforeCall)).toEqual({ kind: 'writing' });

    const withCall: Message = {
      ...beforeCall,
      tool_calls: [searchCall],
      parts: [
        { type: 'text', content: 'Checking now' },
        { type: 'tool_call', call: searchCall },
      ],
    };
    const viewAfter = buildWorkflowView([withCall], [withCall], { isLive: true, projectSourcesCount: 0 });
    expect(viewAfter.steps.map(step => step.kind)).toEqual(['text', 'tool']);
    expect(viewAfter.answerText).toBe('');
    expect(getLiveActivity(viewAfter, withCall)).toMatchObject({ kind: 'tool', call: searchCall });
  });

  it('joins trailing length-continuation rounds and keeps errors and maps in the answer', () => {
    const searchCall: ToolCall = { function: { name: 'search_web', arguments: { query: 'cafes' } } };
    const mapData = { center: [0, 0] as [number, number], userLocation: null, places: [] };
    const round1: Message = {
      id: 'a1',
      role: 'assistant',
      content: 'Part 1\n\nError: dropped',
      timestamp: 1,
      workflowId: 'wf-1',
      tool_calls: [searchCall],
      parts: [
        { type: 'tool_call', call: searchCall },
        { type: 'map', mapData },
        { type: 'text', content: '\n\nError: dropped' },
      ],
    };
    const toolMsg: Message = { id: 't1', role: 'tool', name: 'search_web', content: '{}', timestamp: 2, workflowId: 'wf-1' };
    const round2: Message = {
      id: 'a2',
      role: 'assistant',
      content: 'Continued text.',
      timestamp: 3,
      workflowId: 'wf-1',
      parts: [{ type: 'text', content: 'Continued text.' }],
    };
    const history = [round1, toolMsg, round2];
    const view = buildWorkflowView(history, history, { isLive: false, projectSourcesCount: 0 });
    expect(view.legacyMapAttachments).toEqual([{ type: 'map', mapData }]);
    expect(view.answerParts).toEqual([
      { type: 'text', content: '\n\nError: dropped' },
      { type: 'text', content: 'Continued text.' },
    ]);
    expect(view.answerText).toBe('Error: dropped\n\nContinued text.');
  });

  it('keeps ask_user and pending approvals in interactiveCalls and marks denied/failed/running states', () => {
    const askCall: ToolCall = { function: { name: 'ask_user', arguments: { question: 'Which one?' } } };
    const execCall: ToolCall = { function: { name: 'execute_code', arguments: { language: 'python', code: 'print(1)' } } };

    const askRound: Message = {
      id: 'a1',
      role: 'assistant',
      content: 'Sure',
      timestamp: 1,
      workflowId: 'wf-1',
      tool_calls: [askCall],
      parts: [
        { type: 'text', content: 'Sure' },
        { type: 'tool_call', call: askCall },
      ],
    };
    const askView = buildWorkflowView([askRound], [askRound], { isLive: false, projectSourcesCount: 0 });
    expect(askView.steps).toEqual([]);
    expect(askView.answerText).toBe('Sure');
    expect(askView.interactiveCalls).toHaveLength(1);
    expect(askView.interactiveCalls[0].call).toBe(askCall);

    const execRound: Message = {
      id: 'a2',
      role: 'assistant',
      content: '',
      timestamp: 2,
      workflowId: 'wf-2',
      tool_calls: [execCall],
    };
    const pendingView = buildWorkflowView([execRound], [execRound], { isLive: false, projectSourcesCount: 0 });
    expect(pendingView.steps).toEqual([]);
    expect(pendingView.interactiveCalls).toMatchObject([{ call: execCall, pendingApproval: true }]);

    const deniedMsg: Message = {
      id: 't-denied',
      role: 'tool',
      name: 'execute_code',
      content: JSON.stringify({ denied: true, success: false, error: 'Denied' }),
      timestamp: 3,
      workflowId: 'wf-2',
    };
    const deniedView = buildWorkflowView([execRound, deniedMsg], [execRound, deniedMsg], { isLive: false, projectSourcesCount: 0 });
    expect(deniedView.interactiveCalls).toEqual([]);
    expect(deniedView.steps[0]).toMatchObject({ kind: 'tool', state: 'denied' });

    const timeoutMsg: Message = {
      id: 't-timeout',
      role: 'tool',
      name: 'execute_code',
      content: JSON.stringify({ exit_code: null, success: false, error: 'Timed out', running: false }),
      timestamp: 3,
      workflowId: 'wf-2',
    };
    const timeoutView = buildWorkflowView([execRound, timeoutMsg], [execRound, timeoutMsg], { isLive: false, projectSourcesCount: 0 });
    expect(timeoutView.steps[0]).toMatchObject({ kind: 'tool', state: 'failed', timedOut: true });
  });

  it('treats running tool results as running only while live and derives live activity', () => {
    const searchCall: ToolCall = { function: { name: 'search_web', arguments: { query: 'test' } } };
    const round: Message = {
      id: 'a1',
      role: 'assistant',
      content: '',
      timestamp: 1,
      workflowId: 'wf-1',
      tool_calls: [searchCall],
    };
    const progressMsg: Message = {
      id: 't1',
      role: 'tool',
      name: 'search_web',
      content: JSON.stringify({ running: true }),
      timestamp: 2,
      workflowId: 'wf-1',
    };
    const liveView = buildWorkflowView([round, progressMsg], [round, progressMsg], { isLive: true, projectSourcesCount: 0 });
    expect(liveView.steps[0]).toMatchObject({ kind: 'tool', state: 'running' });
    expect(getLiveActivity(liveView, round)).toMatchObject({ kind: 'tool', call: searchCall });

    const stoppedView = buildWorkflowView([round, progressMsg], [round, progressMsg], { isLive: false, projectSourcesCount: 0 });
    expect(stoppedView.steps[0]).toMatchObject({ kind: 'tool', state: 'done' });

    const doneMsg: Message = { ...progressMsg, content: JSON.stringify({ results: [] }) };
    const betweenRoundsView = buildWorkflowView([round, doneMsg], [round, doneMsg], { isLive: true, projectSourcesCount: 0 });
    expect(getLiveActivity(betweenRoundsView, round)).toEqual({ kind: 'thinking' });
  });

  it('uses workDurationMs without falling back to generationStats.totalDurationSeconds', () => {
    const searchCall: ToolCall = { function: { name: 'search_web', arguments: { query: 'test' } } };
    const toolRound: Message = {
      id: 'a1',
      role: 'assistant',
      content: '',
      timestamp: 1,
      workflowId: 'wf-1',
      tool_calls: [searchCall],
      generationStats: { model: 'test-model', toolSchemaCount: 1, toolCalls: 1, totalDurationSeconds: 12, agentRounds: 2 },
    };
    const toolView = buildWorkflowView([toolRound], [toolRound], { isLive: false, projectSourcesCount: 0 });
    expect(getWorkDoneLabel(toolView, toolRound)).toBe('Worked');
    expect(getWorkDoneLabel(toolView, { ...toolRound, workDurationMs: 5_000 })).toBe('Worked for 5s');

    const thinkingOnly: Message = {
      id: 'a2',
      role: 'assistant',
      content: 'Done',
      timestamp: 2,
      workflowId: 'wf-2',
      parts: [{ type: 'thinking', content: 'Hmm' }],
      generationStats: { model: 'test-model', toolSchemaCount: 0, toolCalls: 0, totalDurationSeconds: 9, agentRounds: 2 },
    };
    const thinkingView = buildWorkflowView([thinkingOnly], [thinkingOnly], { isLive: false, projectSourcesCount: 0 });
    expect(getWorkDoneLabel(thinkingView, thinkingOnly)).toBe('Thought');
    expect(getWorkDoneLabel(thinkingView, { ...thinkingOnly, workDurationMs: 3_000 })).toBe('Thought for 3s');
  });

  it('hides unstarted tool calls that come after a pending approval call on the same message', () => {
    const calcCall: ToolCall = { function: { name: 'calculator', arguments: { expression: '1+1' } } };
    const execCall: ToolCall = { function: { name: 'execute_code', arguments: { language: 'python', code: 'print(1)' } } };
    const fetchCall: ToolCall = { function: { name: 'fetch_web_page', arguments: { url: 'https://example.com' } } };
    const unitCall: ToolCall = { function: { name: 'convert_units', arguments: { value: 1, from_unit: 'km', to_unit: 'mi' } } };

    const assistantMsg: Message = {
      id: 'a1',
      role: 'assistant',
      content: '',
      timestamp: 1,
      workflowId: 'wf-1',
      tool_calls: [calcCall, execCall, fetchCall, unitCall],
    };
    const calcResult: Message = {
      id: 't1',
      role: 'tool',
      name: 'calculator',
      content: JSON.stringify({ result: 2 }),
      timestamp: 2,
      workflowId: 'wf-1',
    };

    const history = [assistantMsg, calcResult];
    const view = buildWorkflowView(history, history, { isLive: false, projectSourcesCount: 0 });

    expect(view.steps).toHaveLength(1);
    expect(view.steps[0]).toMatchObject({ kind: 'tool', call: calcCall, state: 'done' });
    expect(view.interactiveCalls).toHaveLength(1);
    expect(view.interactiveCalls[0]).toMatchObject({ call: execCall, pendingApproval: true });
    expect(getWorkDoneLabel(view, assistantMsg)).toBe('Waiting for approval');
  });

  it('suppresses interactive cards while streaming (isLive: true) and surfaces them on pause', () => {
    const askCall: ToolCall = { function: { name: 'ask_user', arguments: { question: 'Pick one?' } } };
    const execCall: ToolCall = { function: { name: 'execute_code', arguments: { language: 'python', code: 'print(1)' } } };

    const askRound: Message = {
      id: 'a-ask',
      role: 'assistant',
      content: '',
      timestamp: 1,
      workflowId: 'wf-live',
      tool_calls: [askCall, execCall],
      parts: [
        { type: 'thinking', content: 'Planning', durationMs: 2000 },
        { type: 'tool_call', call: askCall },
        { type: 'tool_call', call: execCall },
      ],
    };

    const liveView = buildWorkflowView([askRound], [askRound], { isLive: true, projectSourcesCount: 0 });
    expect(liveView.interactiveCalls).toEqual([]);
    expect(liveView.steps).toHaveLength(1);
    expect(liveView.steps[0].kind).toBe('thinking');

    const pausedView = buildWorkflowView([askRound], [askRound], { isLive: false, projectSourcesCount: 0 });
    expect(pausedView.interactiveCalls).toHaveLength(1);
    expect(pausedView.interactiveCalls[0].call).toBe(askCall);
    expect(pausedView.steps).toHaveLength(1);
    expect(getWorkDoneLabel(pausedView, askRound)).toBe('Waiting for your answer');
  });

  it('folds answered ask_user chronologically into steps and moves earlier preamble text out of final answer', () => {
    const askCall: ToolCall = { function: { name: 'ask_user', arguments: { question: 'Color?', options: ['Red', 'Blue'] } } };
    const timeCall: ToolCall = { function: { name: 'get_world_time', arguments: { timezone: 'UTC' } } };
    const round1: Message = {
      id: 'a1',
      role: 'assistant',
      content: 'Quick question first',
      timestamp: 1,
      workflowId: 'wf-1',
      tool_calls: [askCall, timeCall],
      parts: [
        { type: 'text', content: 'Quick question first' },
        { type: 'tool_call', call: askCall },
        { type: 'tool_call', call: timeCall },
      ],
    };
    const askAnswer: Message = {
      id: 't-ask',
      role: 'tool',
      name: 'ask_user',
      content: JSON.stringify({ answer: 'Blue' }),
      timestamp: 2,
      workflowId: 'wf-1',
    };
    const timeResult: Message = {
      id: 't-time',
      role: 'tool',
      name: 'get_world_time',
      content: JSON.stringify({ time: '12:00' }),
      timestamp: 3,
      workflowId: 'wf-1',
    };
    const round2: Message = {
      id: 'a2',
      role: 'assistant',
      content: 'All done with Blue!',
      timestamp: 4,
      workflowId: 'wf-1',
      workDurationMs: 9_000,
      parts: [{ type: 'text', content: 'All done with Blue!' }],
    };

    const history = [round1, askAnswer, timeResult, round2];
    const view = buildWorkflowView(history, history, { isLive: false, projectSourcesCount: 0 });

    expect(view.interactiveCalls).toEqual([]);
    expect(view.steps.map(step => (step.kind === 'tool' ? step.call.function.name : step.kind))).toEqual([
      'text',
      'ask_user',
      'get_world_time',
    ]);
    expect(view.answerText).toBe('All done with Blue!');
    expect(getWorkflowAnswerText(history)).toBe('All done with Blue!');
    expect(getWorkDoneLabel(view, round2)).toBe('Worked for 9s');
  });

  it('hides unstarted future tool calls while an earlier tool in the same batch is actively running', () => {
    const tool1: ToolCall = { function: { name: 'get_world_time', arguments: { timezone: 'UTC' } } };
    const tool2: ToolCall = { function: { name: 'search_web', arguments: { query: 'cats' } } };
    const tool3: ToolCall = { function: { name: 'get_weather', arguments: { location: 'Paris' } } };
    const tool4: ToolCall = { function: { name: 'get_system_info', arguments: {} } };

    const assistantMsg: Message = {
      id: 'a1',
      role: 'assistant',
      content: '',
      timestamp: 1,
      workflowId: 'wf-1',
      tool_calls: [tool1, tool2, tool3, tool4],
    };
    const tool1Done: Message = {
      id: 't1',
      role: 'tool',
      name: 'get_world_time',
      content: JSON.stringify({ time: '12:00' }),
      timestamp: 2,
      workflowId: 'wf-1',
    };

    const history = [assistantMsg, tool1Done];
    const liveView = buildWorkflowView(history, history, { isLive: true, projectSourcesCount: 0 });

    expect(liveView.steps).toHaveLength(2);
    expect(liveView.steps[0]).toMatchObject({ kind: 'tool', call: tool1, state: 'done' });
    expect(liveView.steps[1]).toMatchObject({ kind: 'tool', call: tool2, state: 'running' });
    expect(getLiveActivity(liveView, assistantMsg)).toMatchObject({ kind: 'tool', call: tool2 });
  });

  it('collects generated cards in chronological creation order and deduplicates legacy maps', () => {
    const imgAtt = { type: 'generated-image' as const, name: 'one.png', url: '/api/image-gen/images/one.png' };
    const mapData = { center: [10, 20] as [number, number], userLocation: null, places: [] };
    const mapAtt = { type: 'map' as const, mapData };
    const diagramAtt = { type: 'diagram' as const, title: 'Flow', mermaidCode: 'flowchart LR\nA-->B' };
    const legacyMapData = { center: [30, 40] as [number, number], userLocation: null, places: [] };

    const round1: Message = {
      id: 'a1',
      role: 'assistant',
      content: '',
      timestamp: 1,
      workflowId: 'wf-cards',
      attachments: [imgAtt, mapAtt],
      parts: [{ type: 'map', mapData }],
    };
    const round2: Message = {
      id: 'a2',
      role: 'assistant',
      content: 'Done.',
      timestamp: 2,
      workflowId: 'wf-cards',
      attachments: [diagramAtt],
      parts: [
        { type: 'map', mapData: legacyMapData },
        { type: 'text', content: 'Done.' },
      ],
    };
    const mergedDisplay: Message = {
      ...round1,
      attachments: [imgAtt, mapAtt, diagramAtt],
    };

    const view = buildWorkflowView([round1, round2], [round1, round2], { isLive: false, projectSourcesCount: 0 });
    const cards = getWorkflowGeneratedCards(mergedDisplay, [round1, round2], view);

    expect(cards).toEqual([imgAtt, mapAtt, diagramAtt, { type: 'map', mapData: legacyMapData }]);
  });

  it('marks validation-failed ask_user calls as failed steps instead of interactive cards', () => {
    const invalidAskCall: ToolCall = {
      function: { name: 'ask_user', arguments: { question: 'Which one?', options: ['Only one'] } },
    };
    const round1: Message = {
      id: 'a-invalid-ask',
      role: 'assistant',
      content: '',
      timestamp: 1,
      workflowId: 'wf-invalid-ask',
      tool_calls: [invalidAskCall],
      parts: [{ type: 'tool_call', call: invalidAskCall }],
    };
    const validationError: Message = {
      id: 't-invalid-ask',
      role: 'tool',
      name: 'ask_user',
      content: JSON.stringify({ error: 'options must contain between 2 and 4 items.' }),
      timestamp: 2,
      workflowId: 'wf-invalid-ask',
    };

    const history = [round1, validationError];
    const view = buildWorkflowView(history, history, { isLive: false, projectSourcesCount: 0 });

    expect(view.interactiveCalls).toEqual([]);
    expect(view.steps).toHaveLength(1);
    expect(view.steps[0]).toMatchObject({
      kind: 'tool',
      call: invalidAskCall,
      resultMessage: validationError,
      state: 'failed',
    });
  });
});
