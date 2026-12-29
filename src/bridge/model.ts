import type { CardConfig } from './config';
import { messages } from './messages';

const MAX_BYTES = 64 * 1024 * 1024;
const GLB_MAGIC = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;
/** No escapes, dot segments, empty segments or hosts. `?v=` is allowed for cache busting. */
const modelPath = /^\/local\/(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.glb(?:\?v=[\w.-]{1,64})?$/i;

export function isModelPath(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 512 && modelPath.test(value);
}

/** Largest base64 text accepted, about 6 MB of model. */
const MAX_BASE64 = 8 * 1024 * 1024;

/** Cheap check for config parsing: the base64 of a glTF 2 binary header. */
export function isModelData(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_BASE64 && value.trimStart().startsWith('Z2xURgIA');
}

type Fields = Record<string, unknown>;
const isFields = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

function readDocument(data: ArrayBuffer): Fields {
  const view = new DataView(data);
  if (
    data.byteLength < 20 ||
    view.getUint32(0, true) !== GLB_MAGIC ||
    view.getUint32(4, true) !== 2 ||
    view.getUint32(8, true) !== data.byteLength ||
    view.getUint32(16, true) !== JSON_CHUNK
  ) throw new Error(messages.model);
  const length = view.getUint32(12, true);
  if (length > data.byteLength - 20) throw new Error(messages.model);
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 20, length)));
  } catch {
    throw new Error(messages.model);
  }
  if (!isFields(parsed)) throw new Error(messages.model);
  return parsed;
}

/**
 * Accepts only a self-contained GLB: no buffer or image may point at another file, and
 * nothing may need a separately downloaded decoder. Every room mesh must be present.
 */
export function checkModel(data: ArrayBuffer, meshes: readonly string[]): Set<string> {
  const gltf = readDocument(data);
  for (const source of [...list(gltf.buffers), ...list(gltf.images)]) {
    if (!isFields(source)) throw new Error(messages.model);
    const { uri } = source;
    if (uri !== undefined && !(typeof uri === 'string' && /^data:/i.test(uri))) {
      throw new Error(messages.model);
    }
  }
  if (
    list(gltf.extensionsUsed).includes('KHR_draco_mesh_compression') ||
    list(gltf.extensionsRequired).some((name) =>
      name === 'EXT_meshopt_compression' || name === 'KHR_texture_basisu')
  ) throw new Error(messages.model);
  // Only the default scene is displayed. Walk children first when checking whether
  // a named group contains geometry. Avoid recursive calls for deeply nested files.
  const nodes = list(gltf.nodes);
  const definitions = list(gltf.meshes);
  const scene = list(gltf.scenes)[typeof gltf.scene === 'number' ? gltf.scene : 0];
  if (!isFields(scene)) throw new Error(messages.model);
  const pending = [...list(scene.nodes)];
  const visible = new Map<number, Fields>();
  for (const index of pending) {
    if (typeof index !== 'number' || visible.has(index)) continue;
    const node = nodes[index];
    if (!isFields(node)) continue;
    visible.set(index, node);
    for (const child of list(node.children)) pending.push(child);
  }

  const geometry = new Set<number>();
  const seen = new Set<string>();
  const names = new Set<string>();
  for (const [index, node] of [...visible].reverse()) {
    const mesh = typeof node.mesh === 'number' ? definitions[node.mesh] : undefined;
    if (isFields(mesh) || list(node.children).some(id => typeof id === 'number' && geometry.has(id))) {
      geometry.add(index);
    }
    // GLTFLoader prefers a node's name over the mesh name. Reject ambiguous names.
    const name = node.name || (isFields(mesh) && mesh.name);
    if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(name)) continue;
    if (seen.has(name)) names.delete(name);
    else if (geometry.has(index)) names.add(name);
    seen.add(name);
  }
  if (!meshes.every((mesh) => names.has(mesh))) throw new Error(messages.config);
  return new Set([...names].reverse());
}

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

/** Fetches the owner's model from this Home Assistant origin only. */
export async function loadModel(
  path: string,
  meshes: readonly string[],
  origin: string,
  signal: AbortSignal,
  fetcher: Fetcher = (url, init) => fetch(url, init),
): Promise<ArrayBuffer> {
  if (!isModelPath(path)) throw new Error(messages.model);
  const url = new URL(path, origin);
  if (url.origin !== origin) throw new Error(messages.model);
  let data: ArrayBuffer;
  try {
    const response = await fetcher(url.href, {
      signal, mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
    });
    if (!response.ok || Number(response.headers.get('content-length') ?? 0) > MAX_BYTES) {
      throw new Error(messages.model);
    }
    data = await response.arrayBuffer();
  } catch {
    throw new Error(messages.model);
  }
  if (data.byteLength > MAX_BYTES) throw new Error(messages.model);
  checkModel(data, meshes);
  return data;
}

export function decodeModel(base64: string, meshes: readonly string[]): ArrayBuffer {
  let binary: string;
  try {
    binary = atob(base64);
  } catch {
    throw new Error(messages.model);
  }
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  checkModel(bytes.buffer, meshes);
  return bytes.buffer;
}

/** The owner's model from either source, or undefined for the bundled rooms. */
export async function openModel(
  config: CardConfig, origin: string, signal: AbortSignal,
): Promise<ArrayBuffer | undefined> {
  const meshes = config.rooms.map((room) => room.mesh);
  if (config.modelData !== undefined) return decodeModel(config.modelData, meshes);
  if (config.model !== undefined) return loadModel(config.model, meshes, origin, signal);
  return undefined;
}
