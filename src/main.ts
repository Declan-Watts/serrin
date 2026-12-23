import { sample, simulate } from './simulator';
import { sampleFamily } from './demo-family';
import { mount } from './ui';

const host = document.querySelector<HTMLElement>('#app')!;
let state = sample();
function start() {
  return mount(host, state, command => {
    state = simulate(state, command);
    ui.update(state);
  }, {
    demo: true,
    family: sampleFamily(),
    reset() {
      ui.destroy();
      host.replaceChildren();
      state = sample();
      ui = start();
    },
  });
}
let ui = start();
