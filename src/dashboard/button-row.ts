import { Pencil, Plus } from 'lucide';
import { button, dismissable, h, icon, text } from '../ui/dom';
import { glyphs, type ButtonIcon } from './actions';
import { buttonEditor } from './button-editor';
import type { Buttons, ShownButton } from './buttons';
import { copy } from './copy';
import type { Source } from './shared';
import { alarm } from './time';

/** The second half of a double tap lands within this time, on whatever has appeared under the finger. */
const ARM_MS = 500;

export interface ButtonRow { el: HTMLElement; sync(): void; dispose(): void }
/** The buttons for one key. `manage` also offers an administrator to add and edit them. */
export type Rows = (key: string, manage?: boolean) => ButtonRow;

export interface Question {
  title: string;
  note?: string;
  confirm: string;
  danger?: boolean;
  /** Where the press was, so the answer is never put under it. */
  at?: { x: number; y: number };
  run(): void;
}
/** Returns the way to withdraw the question. It does nothing once another one is open. */
export type Ask = (question: Question) => () => void;

export const pressAt = (event: MouseEvent): Question['at'] =>
  event.detail ? { x: event.clientX, y: event.clientY } : undefined;

/** A held Enter or Space must not press anything again and again. */
function ignoreRepeats(el: HTMLElement): void {
  el.addEventListener('keydown', event => { if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault(); }, true);
}

/** Room between the press that opened a question and the button that answers it. */
const CLEAR = 24;

export function askDialog() {
  const title = h('h2', { id: 'ask-title' });
  const note = h('p', { class: 'note' });
  const no = button({ class: 'button', 'data-act': 'ask-cancel' }, () => el.close(), copy.cancel);
  const yes = button({ class: 'button', 'data-act': 'ask-confirm' }, () => {
    if (performance.now() - opened < ARM_MS) return;
    const run = answer;
    answer = undefined;
    el.close();
    run?.();
  });
  const el = h('dialog', { class: 'room-dialog ask-dialog', 'aria-labelledby': 'ask-title' },
    h('div', { class: 'room-dialog-body' }, h('header', { class: 'panel-head' }, title), note, h('div', { class: 'ask-answers' }, no, yes)));
  const reveal = dismissable(el);
  ignoreRepeats(el);
  let opened = 0;
  let answer: (() => void) | undefined;
  /** How far down, or up when negative, the confirming answer must go to clear a press. Zero when it does already. */
  function distance({ x, y }: { x: number; y: number }): number {
    const box = yes.getBoundingClientRect();
    if (x <= box.left - CLEAR || x >= box.right + CLEAR || y <= box.top - CLEAR || y >= box.bottom + CLEAR) return 0;
    const down = y + CLEAR - box.top, up = y - CLEAR - box.bottom, whole = el.getBoundingClientRect();
    const past = [down, up].map(by => Math.max(0, whole.bottom + by - innerHeight, -(whole.top + by)));
    return past[0] === past[1] ? (down < -up ? down : up) : past[0] < past[1] ? down : up;
  }
  /** The dialog opens without moving, so what is measured here is where the answers stay. */
  function place(at: { x: number; y: number }): void {
    if (!distance(at)) return;
    el.setAttribute('data-flip', '');
    const by = distance(at);
    if (by) el.style.translate = `0 ${Math.ceil(Math.abs(by)) * Math.sign(by)}px`;
  }
  return {
    el,
    open(question: Question): () => void {
      if (el.open) return () => {};
      answer = question.run;
      text(title, question.title);
      text(note, question.note ?? '');
      note.hidden = !question.note;
      text(yes, question.confirm);
      yes.setAttribute('class', question.danger ? 'button danger' : 'button primary');
      el.removeAttribute('data-flip');
      el.style.translate = '';
      reveal();
      opened = performance.now();
      no.focus();
      if (question.at) place(question.at);
      return () => {
        if (answer !== question.run) return;
        answer = undefined;
        if (el.open) el.close();
      };
    },
    close(): void { if (el.open) el.close(); },
  };
}

/** Every row of one card, with the two dialogs they share. The dialogs sit outside the panels, so a rebuilt panel keeps them. */
export function buttonTools(source: Source, desk: Buttons) {
  const ask = askDialog();
  const editor = buttonEditor(desk, ask.open, source.notify);
  let closed = -Infinity;
  for (const { el } of [ask, editor]) el.addEventListener('close', () => { closed = performance.now(); });

  const row: Rows = (key, manage = true) => {
    /** When these buttons last took their places, or changed between running and being edited. */
    let settled = 0;
    let order = '';
    let question: { id: string; revision: string; withdraw(): void } | undefined;
    const shown = new Map<string, { el: HTMLButtonElement; paint(item: ShownButton): void }>();
    const items = h('div', { class: 'button-list' });
    const hint = h('p', { class: 'button-hint', role: 'status' });
    const add = button({ class: 'button quiet', 'data-act': 'button-add' }, () => editor.open(key), icon(Plus, 18), copy.add);
    const editWord = h('span', {});
    const edit = button({ class: 'button quiet', 'data-act': 'button-edit', 'aria-pressed': 'false' }, () => {
      editing = !editing;
      sync();
    }, icon(Pencil, 17), editWord);
    const controls = h('div', { class: 'button-manage', hidden: true }, add, edit);
    const el = h('div', { class: 'button-row', role: 'group', 'aria-label': copy.buttons, 'data-key': key }, items, hint, controls);
    const clock = alarm(sync);
    ignoreRepeats(el);
    let editing = false;
    let wasEditing = false;
    let disposed = false;

    async function run({ id, revision, name }: ShownButton): Promise<void> {
      const answer = await desk.press(key, id, revision);
      if (!answer.ok && answer.message) source.notify(name + ': ' + answer.message);
    }
    /** `item` is what the button said when it was pressed, so nothing else can run in its place. */
    function press(item: ShownButton, event: MouseEvent): void {
      if (event.detail && performance.now() - Math.max(settled, closed) < ARM_MS) return;
      if (editing) {
        if (item.own && source.online()) editor.open(key, item.id);
      } else if (!item.enabled || item.busy) return;
      else if (item.confirm) {
        const withdraw = ask.open({ title: copy.askTitle(item.name), confirm: copy.askRun, at: pressAt(event), run: () => void run(item) });
        question = { id: item.id, revision: item.revision, withdraw };
      } else void run(item);
    }

    function make(id: string) {
      const glyph = h('span', { class: 'glyph' });
      const word = h('span', { class: 'button-word' });
      const face = h('button', { type: 'button', class: 'button', 'data-button': id }, glyph, word);
      let now: ShownButton | undefined;
      let down: string | undefined;
      let held: string | undefined;
      face.addEventListener('pointerdown', () => { down = now?.revision; });
      // Space presses when it is let go. A screen reader presses without any key.
      face.addEventListener('keydown', event => { if (!event.repeat && (event.key === 'Enter' || event.key === ' ')) held = now?.revision; });
      face.addEventListener('click', event => {
        const began = event.detail ? down : held ?? now?.revision;
        held = undefined;
        // It became another action between the press going down and lifting.
        if (now && began === now.revision) press(now, event);
      });
      let drawn: ButtonIcon | undefined;
      return {
        el: face,
        paint(item: ShownButton): void {
          now = item;
          if (drawn !== item.icon) {
            drawn = item.icon;
            glyph.replaceChildren(...(drawn ? [icon(glyphs[drawn], 19)] : []));
          }
          text(word, item.name);
          const look = item.primary && !editing ? 'button primary' : 'button';
          if (face.getAttribute('class') !== look) face.setAttribute('class', look);
          face.disabled = editing ? !item.own : !item.enabled;
          if (item.busy) face.setAttribute('aria-busy', 'true');
          else face.removeAttribute('aria-busy');
          if (editing && item.own) face.setAttribute('aria-label', copy.editName(item.name));
          else face.removeAttribute('aria-label');
        },
      };
    }

    function sync(): void {
      if (disposed) return;
      const online = source.online();
      const { buttons, next } = desk.list(key);
      const mine = buttons.some(item => item.own);
      const managed = manage && desk.editable(key);
      // Nobody can be told apart while the connection is down. Leaving edit mode then would turn the next tap into a run.
      if (online && (!managed || !mine)) editing = false;
      if (question && buttons.find(item => item.id === question?.id)?.revision !== question.revision) {
        question.withdraw();
        question = undefined;
      }
      // Buttons keep their element, and only a real change of order moves one, so a press or focus is never lost.
      const wanted = new Set(buttons.map(item => item.id));
      const sequence = [...wanted].join(' ');
      if (sequence !== order || editing !== wasEditing) {
        order = sequence;
        wasEditing = editing;
        settled = performance.now();
      }
      for (const [id, item] of shown) if (!wanted.has(id)) { item.el.remove(); shown.delete(id); }
      buttons.forEach((item, index) => {
        let face = shown.get(item.id);
        if (!face) shown.set(item.id, face = make(item.id));
        face.paint(item);
        const at = items.children[index] ?? null;
        if (at !== face.el) items.insertBefore(face.el, at);
      });
      items.hidden = !buttons.length;
      const hints = editing ? [copy.editHint] : [...new Set(buttons.flatMap(item => item.hint ?? []))];
      text(hint, hints.join(' '));
      hint.hidden = !hints.length;
      if (online) controls.hidden = !managed;
      edit.hidden = !mine;
      edit.setAttribute('aria-pressed', String(editing));
      text(editWord, editing ? copy.editDone : copy.edit);
      el.toggleAttribute('data-editing', editing);
      el.hidden = !buttons.length && controls.hidden;
      if (next === undefined) clock.clear();
      else clock.set(next);
    }

    const unwatch = desk.watch(sync);
    desk.refresh();
    sync();
    return {
      el,
      sync,
      dispose() {
        disposed = true;
        question?.withdraw();
        unwatch();
        clock.clear();
      },
    };
  };

  return {
    row,
    nodes: [editor.el, ask.el],
    close(): void {
      ask.close();
      editor.close();
    },
  };
}
