import { checkModel } from './bridge/model';
import { parseConfig } from './bridge/config';

const input = document.querySelector<HTMLInputElement>('#file')!;
const status = document.querySelector<HTMLElement>('#status')!;
const form = document.querySelector<HTMLFormElement>('#mapping')!;
const rows = document.querySelector<HTMLElement>('#rows')!;
const add = document.querySelector<HTMLButtonElement>('#add')!;
const template = document.querySelector<HTMLTemplateElement>('#room')!;
let names: string[] = [];
let modelData = '';

function addRoom() {
  const row = template.content.firstElementChild!.cloneNode(true) as HTMLElement;
  const floors = row.querySelector('select')!;
  for (const name of names) floors.add(new Option(name, name));
  const used = new Set(Array.from(rows.querySelectorAll('select'), select => select.value));
  floors.value = names.find(name => !used.has(name)) ?? '';
  row.querySelector('button')!.onclick = () => {
    row.remove();
    updateRows();
  };
  rows.append(row);
  updateRows();
}

function updateRows() {
  for (const button of rows.querySelectorAll('button')) button.disabled = rows.childElementCount <= 1;
  add.disabled = rows.childElementCount >= Math.min(64, names.length);
}

add.onclick = addRoom;
input.onchange = async () => {
  const file = input.files?.[0];
  form.hidden = true;
  rows.replaceChildren();
  modelData = '';
  status.textContent = '';
  if (!file) return;
  // Leave space for the rest of the dashboard in a WebSocket message.
  if (file.size > 2 * 1024 * 1024) {
    status.textContent = 'Choose a GLB up to 2 MiB. Reduce textures or simplify the mesh before exporting.';
    return;
  }
  try {
    const data = await file.arrayBuffer();
    if (input.files?.[0] !== file) return;
    names = Array.from(checkModel(data, [])).sort();
    if (!names.length) {
      status.textContent = 'No named floor meshes found in the default scene. Give each floor a unique name starting with a letter or number.';
      return;
    }
    const bytes = new Uint8Array(data);
    const chunks: string[] = [];
    for (let offset = 0; offset < bytes.length; offset += 16384)
      chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 16384)));
    modelData = btoa(chunks.join(''));
    addRoom();
    form.hidden = false;
    status.textContent = 'Choose the floor object for each room you want to control.';
  } catch {
    if (input.files?.[0] !== file) return;
    status.textContent = 'Use a self-contained GLB 2.0 with embedded textures and uncompressed geometry.';
  }
};

form.onsubmit = event => {
  event.preventDefault();
  const rooms = Array.from(rows.children, row => ({
    id: row.querySelector('select')!.value,
    name: row.querySelector<HTMLInputElement>('.name')!.value.trim(),
    light: row.querySelector<HTMLInputElement>('.entity')!.value.trim(),
  }));
  try {
    parseConfig({ rooms, modelData });
  } catch {
    status.textContent = 'Use each floor once. Check the room names and light entity IDs.';
    return;
  }
  const yaml = ['type: custom:serrin-card', 'rooms:'];
  for (const room of rooms) {
    yaml.push('  - id: ' + JSON.stringify(room.id), '    name: ' + JSON.stringify(room.name), '    light: ' + room.light);
  }
  yaml.push('modelData: ' + modelData, '');
  const link = document.createElement('a');
  link.download = 'serrin.private.yaml';
  link.href = URL.createObjectURL(new Blob([yaml.join('\n')], { type: 'text/yaml' }));
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  status.textContent = 'Keep serrin.private.yaml private. Paste its contents into a Manual card in Home Assistant.';
};
