/**
 * Scoped to .stage-root. Set these on any parent to theme the labels: --stage-pin, --stage-ink,
 * --stage-muted, --stage-ring, --stage-lit, --stage-on, --stage-on-ink, --stage-focus.
 */
export const css = /* css */ `
.stage-root{--pin:var(--stage-pin,#fffefb);--ink:var(--stage-ink,#151816);--quiet:var(--stage-muted,#5a615e);--ring:var(--stage-ring,rgba(28,34,30,.13));--lit:var(--stage-lit,#0b7a6c);--on:var(--stage-on,#d3efe6);--on-ink:var(--stage-on-ink,#114c43);--focus:var(--stage-focus,#1b78aa);position:absolute;inset:0;overflow:hidden;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent;cursor:grab;font:inherit;isolation:isolate}
.stage-clear{position:absolute;inset:0}
.stage-loading{position:absolute;inset:0;display:grid;place-items:center;color:var(--quiet);pointer-events:none}
.stage-root.is-ready .stage-loading{display:none}
.stage-root.is-dragging{cursor:grabbing}
.stage-root.is-over{cursor:pointer}
.stage-root canvas{position:absolute;inset:0;width:100%;height:100%;display:block;opacity:0;transform-origin:0 100%;transition:opacity .7s ease}
/* The floor plan stays in the clear area, so its edges fade when it is zoomed in. */
.stage-root.is-plan canvas{-webkit-mask:linear-gradient(90deg,transparent,#000 10px calc(100% - 10px),transparent),linear-gradient(transparent,#000 10px calc(100% - 10px),transparent);-webkit-mask-composite:source-in;mask:linear-gradient(90deg,transparent,#000 10px calc(100% - 10px),transparent),linear-gradient(transparent,#000 10px calc(100% - 10px),transparent);mask-composite:intersect}
.stage-root.is-ready canvas{opacity:1}
.room-pins{position:absolute;inset:0;pointer-events:none;z-index:1}
.room-pin{position:absolute;left:0;top:0;display:flex;align-items:center;pointer-events:auto;will-change:transform;touch-action:inherit;opacity:0;transition:opacity .4s ease}
.stage-root:not(.is-ready) .room-pin{visibility:hidden!important}
.stage-root.is-ready .room-pin,.stage-root.is-plan .room-pin{opacity:1}
.stage-root .room-pin[hidden]{display:none}
.room-pin button{all:unset;box-sizing:border-box;cursor:pointer;touch-action:inherit}
.room-pin .pin-main{position:relative;display:flex;align-items:center;gap:7px;min-height:30px;padding:4px 11px 4px 5px;border-radius:15px;background:var(--pin);color:var(--ink);box-shadow:0 0 0 1px var(--ring),0 3px 10px rgba(17,22,20,.13);white-space:nowrap;font-size:12.5px;line-height:1.15;font-weight:600;transition:background-color .25s,color .25s,box-shadow .25s,scale .16s}
.room-pin .pin-main::before{content:"";position:absolute;inset:-7px}
.room-pin .pin-name{max-width:16ch;overflow:hidden;text-overflow:ellipsis}
.room-pin .pin-state{font-weight:500;color:var(--quiet);font-variant-numeric:tabular-nums}
.room-pin .pin-dial{position:relative;flex:none;width:20px;height:20px;border-radius:50%;background:conic-gradient(var(--lit) calc(var(--level)*360deg),var(--ring) 0)}
.room-pin .pin-dial::after{content:"";position:absolute;inset:2.5px;border-radius:50%;background:var(--pin);transition:background-color .25s}
.room-pin .pin-dial::before{content:"";position:absolute;z-index:1;inset:7px;border-radius:50%;background:var(--quiet);opacity:.6;transition:background-color .25s,opacity .25s}
.room-pin.is-on .pin-main{background:var(--on);color:var(--on-ink)}
.room-pin.is-on .pin-state{color:inherit}
.room-pin.is-on .pin-dial::after{background:var(--on)}
.room-pin.is-on .pin-dial::before{background:var(--lit);opacity:1}
.stage-root .room-pin .pin-main:disabled{opacity:1;color:var(--quiet);cursor:default}
.room-pin.is-held .pin-main{scale:.95}
.room-pin .pin-more{position:absolute;left:100%;top:50%;translate:-4px -50%;display:grid;place-items:center;width:32px;height:32px;border-radius:50%;background:var(--pin);color:var(--ink);box-shadow:0 0 0 1px var(--ring),0 3px 10px rgba(17,22,20,.16);opacity:0;pointer-events:none;transition:opacity .16s,translate .16s}
.room-pin .pin-more svg{width:16px;height:16px;display:block}
.room-pin .pin-more:focus-visible,.room-pin:has(.pin-main:focus-visible) .pin-more{opacity:1;translate:6px -50%;pointer-events:auto}
.room-pin button:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
@media (hover:hover) and (pointer:fine){.room-pin:hover,.room-pin.is-over{z-index:3}.room-pin:hover .pin-more{opacity:1;translate:6px -50%;pointer-events:auto}.room-pin:hover::after{content:"";position:absolute;left:100%;top:-7px;bottom:-7px;width:40px}.room-pin .pin-more{z-index:1}.room-pin.is-over .pin-main{box-shadow:0 0 0 1.5px var(--lit),0 4px 14px rgba(17,22,20,.18)}}
.stage-root.is-narrow .pin-main{gap:6px;padding-right:10px;font-size:12px}
.stage-root .pin-text{display:flex;gap:6px}
.stage-root.is-narrow .pin-main:not(:disabled) .pin-state{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
.room-pin .equipment-main{display:grid;place-items:center;width:44px;height:44px;border-radius:50%}
.equipment-face{position:relative;display:grid;place-items:center;width:34px;height:34px;border-radius:50%;background:var(--pin);color:var(--quiet);box-shadow:0 0 0 1px var(--ring),0 3px 10px rgba(17,22,20,.13);transition:background-color .25s,color .25s,box-shadow .25s,scale .16s}
.equipment-face svg{display:block}
.equipment-pin.is-on .equipment-face{background:var(--lit);color:var(--pin)}
.equipment-pin.is-unavailable .equipment-face{box-shadow:none;outline:1.5px dashed var(--quiet);outline-offset:-1.5px}
.equipment-pin.is-unavailable svg{opacity:.5}
.equipment-pin.is-unavailable .equipment-face::after{content:"";position:absolute;width:24px;height:2px;border-radius:1px;background:currentColor;rotate:45deg;box-shadow:0 0 0 1.5px var(--pin)}
.room-pin.equipment-pin:hover::after{content:none}
.room-pin .equipment-main:focus-visible{outline-offset:-2px}
@media (hover:hover) and (pointer:fine){.equipment-pin:is(:hover,.is-over) .equipment-face{scale:1.08;box-shadow:0 0 0 1.5px var(--lit),0 4px 14px rgba(17,22,20,.18)}}
.equipment-pin.is-held .equipment-face{scale:.94}
.stage-note{position:absolute;z-index:4;left:50%;top:10px;translate:-50% 0;width:max-content;max-width:calc(100% - 24px);box-sizing:border-box;padding:9px 15px;border-radius:14px;background:var(--pin);color:var(--ink);font-size:13px;font-weight:600;line-height:1.35;text-align:center;pointer-events:none;box-shadow:0 0 0 1px var(--ring),0 4px 14px rgba(17,22,20,.12)}
.stage-note[data-kind=error]{background:#a33d1e;color:#fff}
@media (prefers-reduced-motion:reduce){.stage-root canvas,.room-pin,.room-pin *{transition:none}}
`;
