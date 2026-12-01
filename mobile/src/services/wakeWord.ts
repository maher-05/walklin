type WakeFailure = 'permission' | 'runtime' | 'engine' | 'audio' | 'release';

export type WakeEvent = {
  runId: string;
  kind: 'listening' | 'wake' | 'error';
  code?: WakeFailure;
};

export interface WakeEngine {
  isAvailable(): boolean;
  start(runId: string): Promise<void>;
  stop(runId: string): Promise<void>;
  addListener(event: 'onWakeState', callback: (event: WakeEvent) => void): { remove(): void };
}

export type WakeState = {
  phase: 'idle' | 'starting' | 'listening' | 'releasing' | 'acquiring';
  count: number;
  released: boolean;
  acquired: boolean | null;
  error: WakeFailure | 'unavailable' | 'busy' | 'recorder' | null;
};

type Options = {
  engine: WakeEngine | null;
  eligibility: () => 'ready' | 'permission' | 'busy';
  canRecord: () => boolean;
  record: (release: () => Promise<boolean>, current: () => boolean, triggeredByWake: boolean) => Promise<boolean>;
  publish: (state: WakeState) => void;
};

export const initialWakeState: WakeState = {
  phase: 'idle', count: 0, released: true, acquired: null, error: null,
};

let nextRun = 0;

export function createWakeController({ engine, eligibility, canRecord, record, publish }: Options) {
  let state = initialWakeState;
  type Run = { id: string; start: Promise<void> };
  let run: Run | null = null;
  let releaseTarget: Run | null = null;
  let releaseTask: Promise<boolean> | null = null;
  let handoff = false;
  let generation = 0;

  function update(patch: Partial<WakeState>) {
    state = { ...state, ...patch };
    publish(state);
  }

  function release(): Promise<boolean> {
    if (releaseTask) return releaseTask;
    const target = releaseTarget ?? run;
    if (!target || !engine) return Promise.resolve(true);
    run = null;
    releaseTarget = target;
    update({ phase: 'releasing' });
    // Wait for a pending native start to register the run before asking it to stop.
    releaseTask = target.start.catch(() => {}).then(() => engine.stop(target.id)).then(
      () => {
        releaseTarget = null;
        update({ released: true, phase: handoff ? 'acquiring' : 'idle', error: state.error === 'release' ? null : state.error });
        return true;
      },
      () => {
        // Fail closed. Another audio owner must wait until a subsequent stop succeeds.
        update({ released: false, phase: 'idle', error: 'release' });
        return false;
      },
    ).finally(() => { releaseTask = null; });
    return releaseTask;
  }

  async function stop() {
    generation++;
    return release();
  }

  async function start() {
    if (run || releaseTarget || releaseTask || handoff) return;
    if (!engine?.isAvailable()) { update({ error: 'unavailable' }); return; }
    const reason = eligibility();
    if (reason !== 'ready') { update({ error: reason }); return; }
    const id = String(++nextRun);
    const pending = Promise.resolve().then(() => engine.start(id));
    run = { id, start: pending };
    update({ phase: 'starting', released: false, acquired: null, error: null });
    try {
      await pending;
    } catch {
      if (run?.id === id && await release()) update({ error: 'runtime' });
    }
  }

  async function activate(triggeredByWake = false) {
    if (handoff || !canRecord()) return;
    handoff = true;
    const attempt = generation;
    update({ acquired: null, error: null });
    try {
      if (!await release() || generation !== attempt) return;
      if (!canRecord()) { update({ error: 'busy' }); return; }
      update({ phase: 'acquiring' });
      const acquired = await record(release, () => generation === attempt, triggeredByWake);
      if (generation === attempt) update({ phase: 'idle', acquired, error: acquired ? null : 'recorder' });
    } catch {
      if (generation === attempt) update({ phase: 'idle', acquired: false, error: 'recorder' });
    } finally {
      handoff = false;
      if (state.phase === 'acquiring') update({ phase: 'idle' });
    }
  }

  function onEvent(event: WakeEvent) {
    if (run?.id !== event.runId) return;
    if (event.kind === 'listening') {
      update({ phase: 'listening' });
    } else if (event.kind === 'error') {
      const attempt = generation;
      void release().then(ok => {
        if (ok && generation === attempt) update({ error: event.code ?? 'runtime' });
      });
    } else {
      update({ count: state.count + 1 });
      if (eligibility() === 'ready' && canRecord() && !handoff) void activate(true);
      else {
        const attempt = generation;
        void release().then(released => {
          if (released && generation === attempt) update({ error: 'busy' });
        });
      }
    }
  }

  return { start, stop, activate, onEvent, snapshot: () => state, release };
}
