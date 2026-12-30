import { ApiError, updateReadingState } from '../api/client';
import type { ActiveView, ReadingStateItem, ReadingStateUpdateRequest as Patch } from '../types/paper';

const outboxKey = (id: string) => `paperlens_pending_read_v2_${id}`;

export function normalizeActiveView(view: unknown): ActiveView {
  return view === 'pdf' ? 'pdf' : 'bilingual';
}

function merge(a: Patch, b: Patch): Patch {
  return { ...a, ...b };
}

export function pendingRead(id: string): Patch {
  try {
    const value = JSON.parse(localStorage.getItem(outboxKey(id)) || '{}') as Record<string, unknown>;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const clean: Patch = {};
    if (typeof value.last_page_num === 'number' && Number.isInteger(value.last_page_num) && value.last_page_num > 0) {
      clean.last_page_num = value.last_page_num;
    }
    if (
      value.last_active_view === 'pdf' ||
      value.last_active_view === 'bilingual' ||
      value.last_active_view === 'reflow'
    ) {
      clean.last_active_view = normalizeActiveView(value.last_active_view);
    }
    return clean;
  } catch {
    return {};
  }
}

type Job = {
  pending: Patch;
  sending?: Patch;
  timer?: number;
  dirty?: boolean;
  failed?: boolean;
};

export interface NormalizedReadingState extends Omit<ReadingStateItem, 'last_active_view'> {
  last_active_view: ActiveView;
}

// Each document has its own serial queue. Unacknowledged page/view changes survive a reload.
export class ReadingSync {
  private jobs = new Map<string, Job>();
  private closed = new Set<string>();

  constructor(
    private readonly failed: () => void,
    private readonly saved: (state: ReadingStateItem) => void,
  ) {}

  private mirror(id: string, job: Job) {
    try {
      const payload = merge(job.sending ?? {}, job.pending);
      if (Object.keys(payload).length) localStorage.setItem(outboxKey(id), JSON.stringify(payload));
      else localStorage.removeItem(outboxKey(id));
    } catch { /* Private mode still sends directly to the local server. */ }
  }

  restore(id: string, server: ReadingStateItem): NormalizedReadingState {
    const job = this.jobs.get(id);
    const local = job ? merge(job.sending ?? {}, job.pending) : pendingRead(id);
    if (!job && Object.keys(local).length) this.queue(id, local, 0);
    return {
      ...server,
      ...local,
      last_active_view: normalizeActiveView(local.last_active_view ?? server.last_active_view),
    };
  }

  queue(id: string, patch: Patch, delay = 350) {
    if (this.closed.has(id)) return;
    const job = this.jobs.get(id) ?? { pending: {} };
    job.pending = merge(job.pending, patch);
    this.jobs.set(id, job);
    this.mirror(id, job);
    window.clearTimeout(job.timer);
    job.timer = window.setTimeout(() => void this.send(id), delay);
  }

  private async send(id: string, unloading = false) {
    const job = this.jobs.get(id);
    if (!job || this.closed.has(id)) return;
    window.clearTimeout(job.timer);
    if (job.sending) {
      job.dirty = true;
      return;
    }
    if (!Object.keys(job.pending).length) return;
    job.sending = job.pending;
    job.pending = {};
    try {
      const state = await updateReadingState(id, job.sending, unloading && JSON.stringify(job.sending).length < 50000);
      if (this.closed.has(id)) return;
      job.failed = false;
      this.saved(state);
    } catch (err: unknown) {
      if (this.closed.has(id)) return;
      if (err instanceof ApiError && err.status === 404) {
        this.forget(id);
        return;
      }
      job.pending = merge(job.sending, job.pending);
      if (!job.failed) this.failed();
      job.failed = true;
    }
    job.sending = undefined;
    this.mirror(id, job);
    if (job.failed) job.timer = window.setTimeout(() => void this.send(id), 8000);
    else if (job.dirty || Object.keys(job.pending).length) {
      job.dirty = false;
      void this.send(id);
    } else this.jobs.delete(id);
  }

  flush = (unloading = false) => {
    for (const id of this.jobs.keys()) void this.send(id, unloading);
  };

  forget(id: string) {
    this.closed.add(id);
    window.clearTimeout(this.jobs.get(id)?.timer);
    this.jobs.delete(id);
    this.mirror(id, { pending: {} });
  }
}
