import type { DbActivitySession } from '@lattice/protocol';

export type SessionState = 'active' | 'waiting' | 'open' | 'idle';

/** One reading of the server, for the small charts. */
export interface ActivitySample {
  active: number;
  waiting: number;
  open: number;
}

export function sessionState({ state, waitEvent }: DbActivitySession): SessionState {
  if (state.startsWith('idle in transaction')) return 'open';
  if (state !== 'active') return 'idle';
  // A session that waits for its client has nothing to wait for on the server.
  return waitEvent && !/^(?:client|activity)\b/i.test(waitEvent) ? 'waiting' : 'active';
}

export function sample(sessions: DbActivitySession[], own: string): ActivitySample {
  const result = { active: 0, waiting: 0, open: 0 };
  for (const session of sessions) {
    const state = sessionState(session);
    if (state !== 'idle' && session.application !== own) result[state]++;
  }
  return result;
}
