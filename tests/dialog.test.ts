import { expect, test } from 'bun:test';
import { dismissable } from '../src/ui/dom';

/** A dialog that only knows its listeners. As in a browser, `close` is reported after a while. */
function dialog() {
  const el = new EventTarget() as EventTarget & { close(): void; showModal(): void; open: boolean };
  el.open = false;
  el.showModal = () => { el.open = true; };
  el.close = () => { el.open = false; };
  const open = dismissable(el as unknown as HTMLDialogElement);
  let commands = 0;
  el.addEventListener('click', () => { commands++; });
  open();
  return {
    el, open, commands: () => commands, closed: () => el.dispatchEvent(new Event('close')),
    press: () => el.dispatchEvent(new Event('pointerdown')),
    click: (detail: number) => el.dispatchEvent(Object.assign(new Event('click', { cancelable: true }), { detail })),
  };
}

test('the tap that opens a popup never reaches what is in it', () => {
  const { el, click, commands } = dialog();
  expect(click(1)).toBe(false);
  expect(commands()).toBe(0);
  expect(el.open).toBe(true);
});

test('a press of its own and the keyboard do, and a press outside closes it', () => {
  const { el, click, press, commands } = dialog();
  click(0);
  expect(commands()).toBe(1);
  press(); click(1);
  expect(commands()).toBe(2);
  expect(el.open).toBe(false);
});

test('reopening before the last close is reported neither lets the tap in nor loses the next press', () => {
  const { el, open, closed, click, press, commands } = dialog();
  press(); el.close(); open();
  click(1);
  expect(commands()).toBe(0);
  press(); closed(); click(1);
  expect(commands()).toBe(1);
});
