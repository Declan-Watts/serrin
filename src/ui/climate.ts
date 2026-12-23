import { Fan, Minus, Plus, Power } from 'lucide';
import type { ClimateMode, State } from '../types';
import { atmosphere, type Atmosphere } from './atmosphere';
import { available } from './availability';
import { button, clamp, h, icon, text } from './dom';
import type { View } from './panels';
import type { Context } from './room';

const names: Record<ClimateMode, string> = {
  heat: 'Heat', cool: 'Cool', fan_only: 'Fan', dry: 'Dry', heat_cool: 'Heat / cool', auto: 'Auto', off: 'Off',
};
const actions: Record<Atmosphere, string> = {
  heat: 'Heating to', cool: 'Cooling to', auto: 'Target', dry: 'Dry mode', fan: 'Fan only', off: 'Climate',
};
const fanLabel = (fan: string) => fan.replaceAll('_', ' ').replace(/^./, c => c.toUpperCase());
const degrees = (num: number) => Number(num.toFixed(1)) + '°';
const point = (fraction: number, radius = 96) => {
  const angle = (.75 + 1.5 * fraction) * Math.PI;
  return [120 + radius * Math.cos(angle), 120 + radius * Math.sin(angle)];
};
const arc = 'M' + point(0) + ' A96 96 0 1 1 ' + point(1);
const ticks = Array.from({length: 29}, (_, i) => 'M' + point(i/28, 114) + 'L' + point(i/28, i%4 ? 109 : 105)).join('');

export function climate(ctx: Context): View {
  const modes = h('div', {class: 'hvac-modes', role: 'group', 'aria-label': 'Climate mode'});
  const verb = h('span', {});
  const number = h('strong', {class: 'hvac-temperature'});
  const inside = h('span', {class: 'hvac-inside'});
  const dial = h('div', {class: 'hvac-dial', role: 'slider', tabindex: 0, 'aria-label': 'Target temperature'});
  // These paths come entirely from the fixed dial geometry above.
  dial.innerHTML = `<svg viewBox="0 0 240 240" aria-hidden="true">
    <path class="ticks" d="${ticks}"/><path class="track" d="${arc}"/>
    <path class="level" d="${arc}" pathLength="1"/><circle class="knob" r="8.8"/>
  </svg>`;
  // Only the arc captures touch gestures. The centre and gap still scroll the panel.
  const grip = h('div', {class: 'hvac-hit', 'aria-hidden': 'true'});
  const edge = (radius: number) => Array.from({length: 41}, (_, i) =>
    point((i * 7 - 5) / 270, radius).map(v => (v / 2.4).toFixed(2) + '%').join(' '));
  grip.style.clipPath = 'polygon(' + [...edge(120), ...edge(70).reverse()].join(',') + ')';
  dial.append(h('div', {class: 'hvac-reading'}, verb, number, inside), grip);
  const fill = dial.querySelector<SVGPathElement>('.level')!;
  const knob = dial.querySelector<SVGCircleElement>('.knob')!;
  const down = button({'data-act': 'target-down', 'aria-label': 'Lower temperature'}, () => nudge(-step), icon(Minus));
  const up = button({'data-act': 'target-up', 'aria-label': 'Raise temperature'}, () => nudge(step), icon(Plus));
  const fanText = h('span');
  const fan = button({'data-act': 'fan'}, () => {
    const {fans = [], fan: current} = ctx.state();
    if (fans.length > 1) ctx.act({type: 'fan', fan: fans[(fans.indexOf(current ?? '') + 1) % fans.length]});
  }, icon(Fan, 17), fanText);
  const power = button({'data-act': 'climate-power', role: 'switch', 'aria-label': 'Climate power'}, () => {
    const {climate, target} = ctx.state();
    ctx.act({type: 'climate', on: !climate, target});
  }, icon(Power, 18));
  const card = h('div', {class: 'hvac'},
    modes, h('div', {class: 'hvac-row'}, down, dial, up), h('div', {class: 'hvac-actions'}, fan, power));
  const air = atmosphere(card);
  let min = 16, max = 30, step = .5, canSet = false, live = false, hasTarget = false, speed = 1;
  let mode: Atmosphere = 'off', choices = '';
  let drag: {pointer: number; target: number; initial: number} | undefined;

  function show(value: number) {
    const s = ctx.state();
    const fraction = canSet ? clamp((value - min) / (max - min), 0, 1) : 0;
    fill.style.strokeDasharray = fraction + ' 1';
    const [x, y] = point(fraction);
    knob.style.transform = `translate(${x}px, ${y}px)`;
    const label = !live ? 'Unavailable' : mode === 'off' ? 'Off' : mode === 'fan' ? 'Fan'
      : hasTarget ? degrees(value) : s.inside !== undefined ? degrees(s.inside) : 'On';
    text(number, label);
    number.toggleAttribute('data-word', label.length > 5);
    const active = mode === 'heat' ? 'heating' : mode === 'cool' ? 'cooling' : undefined;
    const action = active && s.action && s.action !== active ? 'Target' : actions[mode];
    const noSetpoint = !hasTarget && s.climate && mode !== 'fan';
    text(verb, !live ? '' : noSetpoint ? (s.inside === undefined ? 'Climate' : 'Inside') : action);
    text(inside, s.inside === undefined || noSetpoint ? '' : degrees(s.inside) + ' inside');
    dial.setAttribute('aria-valuetext', canSet ? label + 'C' : label);
    dial.setAttribute('aria-valuenow', String(canSet ? clamp(value, min, max) : min));
    down.disabled = !canSet || value <= min;
    up.disabled = !canSet || value >= max;
    air?.update(mode, value, s.inside ?? value, speed);
  }
  function commit(value: number) {
    const s = ctx.state();
    const target = Number(clamp(value, min, max).toFixed(2));
    if (canSet && target !== s.target) ctx.act({type: 'climate', on: s.climate, target});
  }
  function nudge(by: number) { commit(ctx.state().target + by); }
  function preview(event: PointerEvent, start = false) {
    if (event.pointerId !== drag?.pointer) return;
    const box = dial.getBoundingClientRect();
    const x = event.clientX - box.left - box.width / 2, y = event.clientY - box.top - box.height / 2;
    if (Math.hypot(x, y) < box.width * .22) return;
    let angle = (Math.atan2(y, x) / Math.PI + 1.25) % 2;
    // Stay at the same end of the arc when a finger moves through the gap.
    const previous = 1.5 * (drag.target - min) / (max - min);
    if (start && angle > 1.5) angle = angle > 1.75 ? 0 : 1.5;
    else if (!start && (angle > 1.5 || Math.abs(angle - previous) > 1)) angle = previous > .75 ? 1.5 : 0;
    drag.target = clamp(min + Math.round(angle / 1.5 * (max - min) / step) * step, min, max);
    show(drag.target);
  }
  function cancel() {
    if (!drag) return;
    drag = undefined;
    dial.classList.remove('dragging');
    show(ctx.state().target);
  }
  dial.onpointerdown = event => {
    if (event.button !== 0 || !event.isPrimary || !canSet || drag) return;
    if (event.target !== grip) return;
    const initial = ctx.state().target;
    drag = {pointer: event.pointerId, target: initial, initial};
    dial.setPointerCapture(event.pointerId);
    dial.classList.add('dragging');
    preview(event, true);
  };
  dial.onpointermove = event => preview(event);
  dial.onpointerup = event => {
    if (drag?.pointer !== event.pointerId) return;
    const {target} = drag;
    cancel();
    commit(target);
  };
  dial.onpointercancel = dial.onlostpointercapture = cancel;
  dial.onkeydown = event => {
    if (!canSet) return;
    switch (event.key) {
      case 'ArrowRight': case 'ArrowUp': nudge(step); break;
      case 'ArrowLeft': case 'ArrowDown': nudge(-step); break;
      case 'Home': commit(min); break;
      case 'End': commit(max); break;
      case 'Escape': if (!drag) return; cancel(); break;
      default: return;
    }
    event.preventDefault();
  };
  window.addEventListener('blur', cancel);
  return {
    nodes: [card],
    dispose() {
      window.removeEventListener('blur', cancel);
      air?.dispose();
    },
    sync(s: State) {
      live = available(s, 'climate');
      const selected = live && s.climate ? s.mode : 'off';
      const next: Atmosphere = selected === 'fan_only' ? 'fan' : selected === 'heat_cool' ? 'auto' : selected ?? 'auto';
      hasTarget = live && available(s, 'target');
      const lower = s.minTarget ?? (ctx.demo ? 16 : 5), upper = s.maxTarget ?? (ctx.demo ? 30 : 35);
      const stride = s.targetStep && s.targetStep > 0 ? s.targetStep : .5;
      canSet = hasTarget && next !== 'off' && next !== 'fan' && upper > lower;
      if (drag && (!canSet || drag.initial !== s.target || next !== mode || lower !== min || upper !== max || stride !== step)) cancel();
      min = lower; max = upper; step = stride; mode = next;
      card.dataset.mode = mode;
      dial.setAttribute('aria-disabled', String(!canSet));
      dial.tabIndex = canSet ? 0 : -1;
      dial.setAttribute('aria-valuemin', String(min));
      dial.setAttribute('aria-valuemax', String(max));
      const options = s.modes ?? [];
      const key = options.join(',');
      if (key !== choices) {
        choices = key;
        modes.replaceChildren(...options.map(m => button({'data-hvac': m}, () => {
          if (m !== ctx.state().mode) ctx.act({type: 'mode', mode: m});
        }, names[m])));
      }
      modes.hidden = !options.length;
      for (const el of modes.querySelectorAll('button')) {
        el.disabled = !live;
        el.setAttribute('aria-pressed', String(el.dataset.hvac === selected));
      }
      power.hidden = options.includes('off') && options.length > 1;
      power.disabled = !live || s.canPower === false;
      power.setAttribute('aria-checked', String(live && s.climate));
      fan.hidden = !s.fans?.length;
      fan.disabled = !live || !s.climate || (s.fans?.length ?? 0) < 2;
      const fanName = s.fan && fanLabel(s.fan);
      text(fanText, fanName ? 'Fan · ' + fanName : 'Fan');
      fan.setAttribute('aria-label', fanName ? 'Fan speed, ' + fanName + '. Change speed' : 'Change fan speed');
      speed = s.fan === 'quiet' ? .45 : s.fan === 'low' ? .65 : s.fan === 'high' ? 1.86 : s.fan === 'strong' ? 2.1 : 1;
      card.style.setProperty('--fan-time', 2.5 / speed + 's');
      if (!drag) show(s.target);
    },
  };
}
