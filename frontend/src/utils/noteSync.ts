import { ApiError, appendNote, readNote, saveNote } from '../api/client';
import type { NoteItem } from '../types/paper';

export type NoteStatus = 'saved' | 'dirty' | 'saving' | 'error';
type Edit = { type: 'replace'; content: string } | { type: 'append'; content: string; id: string };
type Buffer = {
  server: NoteItem;
  pending: Edit[];
  conflict?: NoteItem;
  saving?: Promise<boolean>;
  timer?: number;
  error?: boolean;
};
export type NoteSnapshot = {
  content: string;
  status: NoteStatus;
  updatedAt: string;
  conflict?: NoteItem;
};

const key = (id: string) => 'paperlens_note_draft_v1_' + id;
const apply = (text: string, operation: Edit) => operation.type === 'replace' ? operation.content
  : [text.trimEnd(), operation.content.trim()].filter(Boolean).join('\n\n') + '\n';

function restore(note: NoteItem): Buffer {
  try {
    const stored = JSON.parse(sessionStorage.getItem(key(note.paper_id)) ?? 'null') as Buffer | null;
    if (stored?.server.paper_id === note.paper_id && typeof stored.server.content_md === 'string' &&
        Array.isArray(stored.pending) && stored.pending.length && stored.pending.every(edit =>
          typeof edit.content === 'string' && (edit.type === 'replace' || (edit.type === 'append' && typeof edit.id === 'string')))) {
      return { server: stored.server, pending: stored.pending };
    }
  } catch { /* Storage may be disabled or contain data from a different build. */ }
  return { server: note, pending: [] };
}

// Keep a separate buffer per paper, including when a slow response arrives for
// a document that is no longer visible. Full edits are versioned. Appends have
// idempotent operation IDs, so another tab's cards and a retry are both safe.
export class NoteSync {
  private docs = new Map<string, Buffer>();
  constructor(private changed: (id: string, state: NoteSnapshot) => void,
              private fail: (id: string, reason: string) => void) {}

  private publish(b: Buffer) {
    const id = b.server.paper_id;
    if (this.docs.get(id) !== b) return;
    try {
      if (b.pending.length) sessionStorage.setItem(key(id), JSON.stringify({ server: b.server, pending: b.pending }));
      else sessionStorage.removeItem(key(id));
    } catch { /* The server queue is independent of session storage. */ }
    this.changed(id, {
      content: b.pending.reduce(apply, b.server.content_md), updatedAt: b.server.updated_at,
      status: b.error || b.conflict ? 'error' : b.saving ? 'saving' : b.pending.length ? 'dirty' : 'saved',
      conflict: b.conflict,
    });
  }

  open(note: NoteItem) {
    const id = note.paper_id;
    const b = this.docs.get(id) ?? restore(note);
    if (!b.saving && !b.pending.length && Date.parse(note.updated_at) >= Date.parse(b.server.updated_at)) b.server = note;
    this.docs.set(id, b);
    this.publish(b);
    if (b.pending.length && !b.conflict) void this.flush(id);
  }

  edit(id: string, text: string) {
    const b = this.docs.get(id);
    if (!b) return;
    const edit: Edit = { type: 'replace', content: text };
    const last = b.pending.length - 1;
    if (last >= (b.saving ? 1 : 0) && b.pending[last]?.type === 'replace') b.pending[last] = edit;
    else b.pending.push(edit);
    this.publish(b);
    window.clearTimeout(b.timer);
    if (!b.conflict) b.timer = window.setTimeout(() => void this.flush(id), 430);
  }

  append(id: string, text: string) {
    const b = this.docs.get(id);
    if (!b || !text.trim()) return Promise.resolve(false);
    const last = b.pending.at(-1);
    if (!last || last.type !== 'append' || last.content !== text) {
      const operationId = globalThis.crypto?.randomUUID?.() ??
        Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
      b.pending.push({ type:'append', id:operationId, content:text });
    }
    this.publish(b);
    return this.flush(id);
  }

  private async send(b: Buffer): Promise<boolean> {
    const id = b.server.paper_id;
    while (b.pending.length && this.docs.get(id) === b) {
      const op = b.pending[0]!;
      try {
        const { note } = op.type === 'append'
          ? await appendNote(id,op.content,op.id)
          : await saveNote(id,op.content,b.server.updated_at);
        if (this.docs.get(id) !== b) return false;
        const expected = apply(b.server.content_md,op);
        b.pending.shift();
        b.server = note;
        if (note.content_md !== expected && b.pending.some(v => v.type === 'replace')) {
          b.conflict = note;
          this.fail(id,'其他窗口刚刚更新了笔记，请对照两个版本。');
          return false;
        }
        this.publish(b);
      } catch (err) {
        if (this.docs.get(id) !== b) return false;
        if (err instanceof ApiError && err.status === 409) {
          try { b.conflict = (await readNote(id)).note; } catch { /* Retry on the next explicit save. */ }
        }
        b.error = true;
        this.fail(id, b.conflict ? '另一窗口更新了这篇笔记，本窗口保留了草稿。' : '草稿暂存于本窗口，请在笔记面板重试。');
        return false;
      }
    }
    return this.docs.get(id) === b;
  }

  flush(id: string): Promise<boolean> {
    const b = this.docs.get(id);
    if (!b || b.conflict) return Promise.resolve(false);
    window.clearTimeout(b.timer);
    if (b.saving) return b.saving.then(ok => ok && b.pending.length ? this.flush(id) : ok);
    if (!b.pending.length) return Promise.resolve(true);
    b.error = false;
    b.saving = this.send(b).finally(() => { b.saving = undefined; this.publish(b); });
    this.publish(b);
    return b.saving;
  }

  flushAll = () => {
    for (const id of this.docs.keys()) void this.flush(id);
  };

  resolve(id: string, choice: 'server' | 'draft' | 'combine') {
    const b = this.docs.get(id);
    if (!b?.conflict || b.saving) return;
    const text = b.pending.reduce(apply, b.server.content_md);
    b.server = b.conflict;
    b.pending = [];
    b.conflict = undefined;
    b.error = false;
    if (choice === 'combine') b.pending.push({ type:'replace', content:[b.server.content_md.trimEnd(),text].filter(Boolean).join('\n\n') });
    if (choice === 'draft') b.pending.push({type:'replace',content:text});
    this.publish(b);
    void this.flush(id);
  }

  forget(id: string) {
    window.clearTimeout(this.docs.get(id)?.timer);
    this.docs.delete(id);
    try { sessionStorage.removeItem(key(id)); } catch { /* disabled storage */ }
  }
}
