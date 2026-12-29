/** Every text that appliance cards and buttons add to the screen. */
export const copy = {
  // Readings
  unavailable: 'Unavailable',
  yes: 'Yes',
  no: 'No',
  progress: 'Progress',
  running: 'Running',

  // Running a button
  noAnswer: 'No answer from Home Assistant yet. It may still go through.',
  failed: 'Home Assistant did not run this.',
  notNow: 'This button cannot be used right now.',
  offline: 'Home Assistant is not connected.',
  changed: 'This button has changed. Check it, then press it again.',
  askTitle: (name: string) => `Run "${name}"?`,
  askRun: 'Run',
  cancel: 'Cancel',

  // Managing buttons
  buttons: 'Buttons',
  add: 'Add button',
  edit: 'Edit buttons',
  editDone: 'Done',
  editHint: 'Tap a button to edit it.',
  editName: (name: string) => `Edit ${name}`,

  // Editor
  newTitle: 'New button',
  editTitle: 'Edit button',
  close: 'Close',
  save: 'Save',
  saving: 'Saving…',
  remove: 'Delete button',
  removeTitle: (name: string) => `Delete "${name}"?`,
  removeNote: 'This removes it from every screen.',
  removeConfirm: 'Delete',
  name: 'Name',
  what: 'What it does',
  fromHome: 'Your home',
  anyAction: 'Any action',
  findThing: 'Search devices, scripts and scenes',
  findAction: 'Search actions',
  findTarget: 'Search targets',
  target: 'Target (optional)',
  data: 'Data as JSON (optional)',
  dataExample: '{"brightness_pct": 40}',
  change: 'Change',
  dropTarget: (name: string) => `Remove ${name}`,
  icon: 'Icon',
  noIcon: 'No icon',
  autoName: (action: string, name: string) => `${action} ${name}`,
  ask: 'Ask before running',
  noMatches: 'Nothing matches.',
  more: (count: number) => `${count} more. Keep typing to narrow the list.`,

  // Editor problems
  needName: 'Enter a name up to 40 characters.',
  needAction: 'Choose what the button does.',
  badJson: 'Data must be a JSON object. Check quotes, commas and curly braces.',
  bigJson: 'The data is too long. The limit is 4 KB.',
  tooManyTargets: 'A button can have up to 32 targets.',
  notAdmin: 'Only an administrator can change buttons.',
  unreadable: 'Could not read the saved buttons, so nothing was changed.',
  saveFailed: 'Home Assistant did not save this.',
  saveNoAnswer: 'No answer from Home Assistant yet. Saving again is safe.',
  gone: 'This button was deleted on another screen.',
  changedElsewhere: 'This button has changed. Close the editor and reopen it.',
  clash: 'Could not verify your changes. Try again.',
  full: 'You can add up to 12 buttons here.',
  invalid: 'Check the button details and try again.',

  // Names for the kinds of things a button can use
  kinds: {
    script: 'Script', scene: 'Scene', automation: 'Automation', button: 'Button', input_button: 'Button helper',
    switch: 'Switch', light: 'Light', fan: 'Fan', cover: 'Cover', lock: 'Lock', media_player: 'Media player',
    vacuum: 'Vacuum', climate: 'Climate', input_boolean: 'Toggle helper', input_select: 'Dropdown helper',
    input_number: 'Number helper', counter: 'Counter', timer: 'Timer',
  } as Readonly<Record<string, string>>,

  // Names for what a button does with them
  actions: {
    run: 'Run', press: 'Press', on: 'Turn on', off: 'Turn off', toggle: 'Toggle', open: 'Open', close: 'Close',
    stop: 'Stop', lock: 'Lock', unlock: 'Unlock', playPause: 'Play or pause', start: 'Start', pause: 'Pause',
    dock: 'Return to dock', next: 'Next option', previous: 'Previous option', up: 'Increase', down: 'Decrease',
    reset: 'Reset', cancel: 'Cancel',
  },

  icons: {
    play: 'Play', pause: 'Pause', stop: 'Stop', clock: 'Clock', cancel: 'Cancel', power: 'Power', bell: 'Bell',
    light: 'Light', fan: 'Fan', heat: 'Heat', water: 'Water', sparkles: 'Sparkles', home: 'Home', lock: 'Lock',
    unlock: 'Unlock', door: 'Door', blinds: 'Blinds', tv: 'TV', music: 'Music', vacuum: 'Vacuum', star: 'Star',
  },
} as const;
