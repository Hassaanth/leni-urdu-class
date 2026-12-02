// Branching conversation engine (pure functions).
import type { ConversationChoice, ConversationNode, ConversationScenario, FormPair } from '../types';
import { forGender } from './exercises';

export interface ConvTurn {
  node: ConversationNode;
  choice?: ConversationChoice;
}

export interface ConvState {
  nodeId: string;
  turns: ConvTurn[];
  best: number;
  ok: number;
  wrong: number;
  ended: boolean;
}

export function startConversation(sc: ConversationScenario): ConvState {
  const node = getNode(sc, sc.start);
  return { nodeId: sc.start, turns: [], best: 0, ok: 0, wrong: 0, ended: !!node.end };
}

export function getNode(sc: ConversationScenario, id: string): ConversationNode {
  const n = sc.nodes.find((x) => x.id === id);
  if (!n) throw new Error(`Missing node ${id} in ${sc.id}`);
  return n;
}

/**
 * Apply a reply. Wrong replies don't advance — the learner gets feedback and tries again.
 * Returns the new state and whether the conversation moved on.
 */
export function reply(sc: ConversationScenario, st: ConvState, choice: ConversationChoice): { state: ConvState; advanced: boolean } {
  if (st.ended) return { state: st, advanced: false };
  const node = getNode(sc, st.nodeId);
  if (choice.quality === 'wrong' || !choice.next) {
    return { state: { ...st, wrong: st.wrong + 1 }, advanced: false };
  }
  const next = getNode(sc, choice.next);
  return {
    state: {
      nodeId: next.id,
      turns: [...st.turns, { node, choice }],
      best: st.best + (choice.quality === 'best' ? 1 : 0),
      ok: st.ok + (choice.quality === 'ok' ? 1 : 0),
      wrong: st.wrong,
      ended: !!next.end,
    },
    advanced: true,
  };
}

/** Find the reply a recognised utterance corresponds to (by the target it matched, either form). */
export function choiceForTarget(node: ConversationNode, roman: string): ConversationChoice | undefined {
  return node.choices?.find((c) => c.roman === roman || c.f?.roman === roman);
}

/**
 * What the learner may say for this node: every reply that fits, in the learner's own form first
 * (feminine when she is a woman), with the masculine form always accepted too.
 */
export function replyTargets(node: ConversationNode, fem: boolean): FormPair[] {
  const out: FormPair[] = [];
  for (const c of (node.choices ?? []).filter((x) => x.quality !== 'wrong')) {
    out.push(forGender(c, fem));
    if (c.f) out.push({ roman: c.roman, urdu: c.urdu }, { roman: c.f.roman, urdu: c.f.urdu });
  }
  const seen = new Set<string>();
  return out.filter((t) => (seen.has(t.roman) ? false : (seen.add(t.roman), true)));
}
