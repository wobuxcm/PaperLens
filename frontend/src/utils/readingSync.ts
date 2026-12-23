import { ApiError, updateReadingState } from '../api/client';
import type { ReadingStateItem, ReadingStateUpdateRequest as Patch } from '../types/paper';

const outboxKey = (id: string) => `paperlens_pending_read_v2_${id}`;

function merge(a: Patch, b: Patch): Patch {
  const merged = { ...a, ...b };
  const additions = [...new Set([
    ...(b.pdf_scratched_word_ids !== undefined ? [] : a.add_pdf_scratched_word_ids ?? []),
    ...(b.add_pdf_scratched_word_ids ?? []),
  ])];
  if (additions.length) merged.add_pdf_scratched_word_ids = additions;
  else delete merged.add_pdf_scratched_word_ids;
  return merged;
}

export function pendingRead(id: string): Patch {
  try {
    const value = JSON.parse(localStorage.getItem(outboxKey(id)) || '{}') as Patch;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const clean: Patch = {};
    if (Number.isInteger(value.last_page_num) && (value.last_page_num ?? 0) > 0) clean.last_page_num = value.last_page_num;
    if (
      value.last_active_view === 'pdf' ||
      value.last_active_view === 'reflow' ||
      value.last_active_view === 'bilingual'
    ) {
      clean.last_active_view = value.last_active_view;
    }
    for (const key of ['pdf_scratched_word_ids', 'add_pdf_scratched_word_ids'] as const) {
      if (Array.isArray(value[key])) clean[key] = value[key].filter((word) => typeof word === 'string').slice(0, 20000);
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

// Each document has its own serial queue. A new scratch adds IDs, only an
// explicit reset replaces the list. Unacknowledged changes survive a reload.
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

  restore(id: string, server: ReadingStateItem, legacy: string[]): ReadingStateItem {
    const job = this.jobs.get(id);
    const local = job ? merge(job.sending ?? {}, job.pending) : pendingRead(id);
    if (!server.updated_at && legacy.length && local.pdf_scratched_word_ids === undefined) {
      local.add_pdf_scratched_word_ids = [...new Set([...legacy, ...(local.add_pdf_scratched_word_ids ?? [])])];
    }
    if (!job && Object.keys(local).length) this.queue(id, local, 0);
    return {
      ...server,
      ...local,
      pdf_scratched_word_ids: [...new Set([
        ...(local.pdf_scratched_word_ids ?? server.pdf_scratched_word_ids),
        ...(local.add_pdf_scratched_word_ids ?? []),
      ])],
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
