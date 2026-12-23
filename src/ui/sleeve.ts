import { createElement } from 'lucide';
import type { Icon } from './dom';

/** Album art for the sample track, drawn from the shapes in the Serrin mark. */
export function sleeve(): SVGElement {
  const dots: Icon = [];
  for (let row = 0; row < 7; row += 1) {
    const y = 92 + row * 9;
    const count = 15 - (row % 2);
    for (let i = 0; i < count; i += 1) {
      const x = 80 + (i - (count - 1) / 2) * 10.6;
      dots.push(['circle', { cx: x.toFixed(1), cy: y, r: (1.1 + row * 0.55).toFixed(2) }]);
    }
  }
  const groove = (r: number): Icon[number] => ['circle', { class: 'groove', cx: 160, cy: 80, r }];
  const art: Icon = [
    ['circle', { class: 'disc', cx: 160, cy: 80, r: 70 }],
    ...[60, 50, 40, 31].map(groove),
    ['path', { class: 'shine', d: 'M160 80 L118 30 A65 65 0 0 1 142 17 Z M160 80 L202 130 A65 65 0 0 1 178 143 Z' }],
    ['circle', { class: 'label', cx: 160, cy: 80, r: 22 }],
    ['circle', { class: 'hole', cx: 160, cy: 80, r: 3.5 }],
    ['rect', { class: 'cover', width: 160, height: 160, rx: 10 }],
    ['circle', { class: 'sun', cx: 80, cy: 78, r: 46 }],
    ...dots.map(([tag, attrs]): Icon[number] => [tag, { ...attrs, class: 'dot' }]),
  ];
  return createElement(art, {
    viewBox: '0 0 236 160',
    width: 236,
    height: 160,
    stroke: 'none',
    class: 'sleeve',
    'aria-hidden': 'true',
  });
}
