import { LoopDefinitionSchema } from '@graphgoblin/contracts';
import { createSystemChatDefinition, enableChatAudio } from '@graphgoblin/domain';
import { afterEach, describe, expect, it } from 'vitest';
import { createNoticeOccurrence, type NoticeOccurrence } from '../components/ui/notice.js';
import {
  hasChatAudioBoundary,
  isProtectedVoiceEdge,
  isProtectedVoiceNode,
  VOICE_STEP_MESSAGE,
} from './chat-protection.js';
import { edgeRemovalRefusal, useEditorStore } from './store.js';
const seed = () => createSystemChatDefinition({ name: 'Gateway chat', harness: 'codex' });
const audio = () =>
  enableChatAudio(seed(), {
    id: 'chat-normalize',
    label: 'Normalize',
    kind: 'script',
    config: {
      command: 'normalizer',
      args: [],
      cwd: 'workspace',
      stdin: 'thread',
      stdout: 'last-output',
    },
    ui: { x: 0, y: 0 },
  });
afterEach(() => useEditorStore.getState().reset());
/**
 * Run `action`, which the store refuses with `message`. The store is then exactly as it was but
 * for the connection notice: its words are `message`, and it is a new refusal, even when the
 * refusal before was in the same words (#626): it has a number of its own (`connectionErrorId`)
 * and a fresh notice occurrence (`connectionOccurrence`), never the one before. Returns what
 * `action` returned, the refusal's number and its occurrence.
 */
function refused<T>(action: () => T, message: string) {
  const before = useEditorStore.getState();
  const result = action();
  const after = useEditorStore.getState();
  expect(after.connectionErrorId).not.toBe(before.connectionErrorId);
  // An actual notice occurrence, as `createNoticeOccurrence` makes one, and not the one before.
  expect(after.connectionOccurrence).toEqual(createNoticeOccurrence());
  expect(after.connectionOccurrence).not.toBe(before.connectionOccurrence);
  expect(after).toEqual({
    ...before,
    connectionError: message,
    connectionErrorId: after.connectionErrorId,
    connectionOccurrence: after.connectionOccurrence,
  });
  return { result, refusal: after.connectionErrorId, occurrence: after.connectionOccurrence! };
}
describe('voice protocol editor protection', () => {
  it('uses canonical input plus system binding rather than names alone', () => {
    expect(hasChatAudioBoundary(seed())).toBe(false);
    expect(hasChatAudioBoundary({ ...seed(), nodes: [] })).toBe(false);
    expect(hasChatAudioBoundary(audio())).toBe(true);
    expect(isProtectedVoiceNode(audio(), false, 'chat-normalize')).toBe(false);
    expect(isProtectedVoiceNode(seed(), true, 'chat-normalize')).toBe(false);
    expect(isProtectedVoiceNode(audio(), true, 'respond')).toBe(false);
    expect(isProtectedVoiceNode(audio(), true, 'chat-normalize')).toBe(true);
    const orphaned = {
      ...seed(),
      nodes: [...seed().nodes, audio().nodes.find((node) => node.id === 'chat-normalize')!],
    };
    expect(isProtectedVoiceNode(orphaned, true, 'chat-normalize')).toBe(true);
  });
  it('preserves the three internal edges while the valid continuation remains editable', () => {
    const definition = audio();
    const protectedEdges = definition.edges.filter((edge) =>
      isProtectedVoiceEdge(definition, true, edge),
    );
    expect(protectedEdges).toHaveLength(3);
    const valid = definition.edges.find(
      (edge) => edge.from.node === 'chat-normalize-check' && edge.from.port === 'valid',
    )!;
    expect(isProtectedVoiceEdge(definition, true, valid)).toBe(false);
    expect(isProtectedVoiceEdge(definition, false, protectedEdges[0]!)).toBe(false);
    useEditorStore.getState().load('gateway', definition);
    useEditorStore.setState({ systemChat: true });
    // Each refusal is an occurrence of its own, though all are in the same words (#626): it has
    // its own number and its own notice occurrence.
    const refusals = new Set<number>();
    const occurrences = new Set<NoticeOccurrence>();
    const refuse = (action: () => unknown) => {
      const { refusal, occurrence } = refused(action, VOICE_STEP_MESSAGE);
      refusals.add(refusal);
      occurrences.add(occurrence);
    };
    for (const id of ['chat-normalize', 'chat-normalize-check', 'chat-normalize-invalid']) {
      refuse(() => useEditorStore.getState().removeNode(id));
      refuse(() => useEditorStore.getState().renameNode(id, `${id}-renamed`));
    }
    for (const edge of protectedEdges) refuse(() => useEditorStore.getState().removeEdge(edge.id));
    expect(refusals.size).toBe(9);
    expect(occurrences.size).toBe(9);
    expect(useEditorStore.getState().definition).toEqual(definition);
    expect(useEditorStore.getState().connectionError).toBe(VOICE_STEP_MESSAGE);
    useEditorStore.getState().removeEdge(valid.id);
    expect(useEditorStore.getState().definition!.edges).toHaveLength(definition.edges.length - 1);
    expect(
      useEditorStore
        .getState()
        .connect({ source: 'chat-normalize-check', sourceHandle: 'valid', target: 'respond' }),
    ).toBeNull();
  });
  it.each([true, false])(
    'refuses an id a protected voice step shares with the valid continuation, whichever is stored first (voice step first: %s)',
    (voiceFirst) => {
      const definition = audio();
      const voice = definition.edges.find(
        (edge) => edge.from.node === 'chat-normalize-check' && edge.from.port === 'invalid',
      )!;
      const valid = definition.edges.find(
        (edge) => edge.from.node === 'chat-normalize-check' && edge.from.port === 'valid',
      )!;
      expect(isProtectedVoiceEdge(definition, true, voice)).toBe(true);
      expect(isProtectedVoiceEdge(definition, true, valid)).toBe(false);
      // The editable continuation carries the voice step's id: one id, two stored connections.
      const twin = { ...valid, id: voice.id };
      const rest = definition.edges.filter((edge) => edge !== voice && edge !== valid);
      const shared = {
        ...definition,
        edges: voiceFirst ? [voice, twin, ...rest] : [twin, voice, ...rest],
      };
      expect(LoopDefinitionSchema.safeParse(shared).success).toBe(true);
      useEditorStore.getState().load('gateway', shared);
      useEditorStore.setState({ systemChat: true });
      const message = `More than one connection uses the ID "${voice.id}", so the editor cannot tell which one you mean. To repair it, remove a Decision route one of them starts from (its review should list just that connection), add the route back and draw its connection again, until one keeps the ID. Otherwise, or without a pointer, correct the ID with PUT /loops/{id}/draft.`;
      // Both records stay, in either order, and the reason is the shared id, not which came first:
      // only the connection notice changes, and refused again it is another occurrence (#626).
      const first = refused(() => useEditorStore.getState().removeEdge(voice.id), message);
      const again = refused(() => useEditorStore.getState().removeEdge(voice.id), message);
      expect(again.refusal).not.toBe(first.refusal);
      expect(again.occurrence).not.toBe(first.occurrence);
      expect(useEditorStore.getState().definition).toBe(shared);
      expect(edgeRemovalRefusal(shared, true, voice.id)).toBe(message);
      // Without the twin, the voice step keeps its own reason and the continuation has none.
      expect(edgeRemovalRefusal(definition, true, voice.id)).toBe(VOICE_STEP_MESSAGE);
      expect(edgeRemovalRefusal(definition, true, valid.id)).toBeUndefined();
    },
  );
  it('prevents internal rewiring through every canvas connection path', () => {
    const definition = audio();
    useEditorStore.getState().load('gateway', definition);
    useEditorStore.setState({ systemChat: true });
    const refusals = new Set<number>();
    const occurrences = new Set<NoticeOccurrence>();
    for (const connection of [
      { source: 'chat-input', sourceHandle: null, target: 'respond' },
      { source: 'chat-normalize', sourceHandle: null, target: 'respond' },
      { source: 'chat-normalize-check', sourceHandle: 'invalid', target: 'respond' },
      { source: 'respond', sourceHandle: null, target: 'chat-normalize' },
    ]) {
      // Each is refused in the same words, as an occurrence of its own, changing nothing else.
      const { result, refusal, occurrence } = refused(
        () => useEditorStore.getState().connect(connection),
        VOICE_STEP_MESSAGE,
      );
      expect(result).toBe(VOICE_STEP_MESSAGE);
      refusals.add(refusal);
      occurrences.add(occurrence);
    }
    expect(refusals.size).toBe(4);
    expect(occurrences.size).toBe(4);
    expect(useEditorStore.getState().definition).toEqual(definition);
  });
  it('ordinary loops retain ordinary rename/delete behavior even with reserved-looking IDs', () => {
    const definition = audio();
    useEditorStore.getState().load('ordinary', definition);
    useEditorStore.getState().renameNode('chat-normalize', 'my-normalizer');
    expect(
      useEditorStore.getState().definition!.nodes.some((node) => node.id === 'my-normalizer'),
    ).toBe(true);
    useEditorStore.getState().removeNode('my-normalizer');
    expect(useEditorStore.getState().definition!.nodes).toHaveLength(definition.nodes.length - 1);
  });
});
