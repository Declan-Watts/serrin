import type { Command, State } from './types';
import { planCommand, type Step } from './bridge/commands';
import { configuredEntities, type CardConfig } from './bridge/config';
import { entityOf, isReachable, usesFahrenheit, type Hass } from './bridge/hass';
import { meets, readField, toState, withField, type Field, type Value } from './bridge/state';

export { parseConfig, type CardConfig } from './bridge/config';
export type { Hass } from './bridge/hass';
export { messages } from './bridge/messages';
export { openModel } from './bridge/model';

/** `waiting`, `unavailable` and `rejected` are keys of `messages`. */
export type Outcome = 'sent' | 'waiting' | 'unavailable' | 'rejected';

/** How long an accepted command stands in for state Home Assistant has not reported yet. */
const INTENT_MS = 3000;
/** How long a command may wait for its turn, or for an answer, before it no longer counts. */
const WAIT_MS = 10_000;

/** One step on its way to Home Assistant. */
class Job {
  sent = false;
  /** Set when the step is given up before it is sent. */
  fate?: Outcome;
  /** The newer job that replaced this one. */
  heir?: Job;
  timer?: ReturnType<typeof setTimeout>;
  done: Promise<Outcome> = Promise.resolve('sent');
  /** Resolves once the job no longer holds up the device: answered, given up or replaced. */
  readonly over: Promise<void>;
  release: () => void = () => {};

  constructor(readonly step: Step) {
    this.over = new Promise((resolve) => { this.release = resolve; });
  }

  /** Once the owner has moved on, only the newer command's outcome matters. */
  settle(outcome: Outcome): Promise<Outcome> {
    return this.heir ? this.heir.done : Promise.resolve(outcome);
  }
}

interface Intent {
  readonly job: Job;
  readonly value: Value;
  /** Values that may still be reported late, from before this job. They do not contradict it. */
  readonly past: ReadonlySet<Value | undefined>;
}

/** Connects one validated card config to the live `hass` object. No DOM and no storage. */
export class Bridge {
  readonly #config: CardConfig;
  readonly #entities: readonly string[];
  readonly #onChange: () => void;
  readonly #intents = new Map<Field, Intent>();
  /** Sent and not answered yet. */
  readonly #active = new Set<Job>();
  #hass: Hass;
  #reported: State;
  #disposed = false;

  /** `onChange` runs when `state` changes for any reason other than `setHass`. */
  constructor(config: CardConfig, hass: Hass, onChange: () => void = () => {}) {
    this.#config = config;
    this.#entities = configuredEntities(config);
    this.#onChange = onChange;
    this.#hass = hass;
    this.#reported = toState(config, hass);
  }

  /**
   * Reported state, overlaid with commands Home Assistant has not reflected yet. Commands are
   * compared with this, so the UI must build them from it. The lock is always as reported.
   */
  get state(): State {
    let shown = this.#reported;
    for (const [field, { value }] of this.#intents) shown = withField(shown, field, value);
    return shown;
  }

  get connected(): boolean {
    return this.#hass.connected !== false;
  }

  /** Home Assistant replaces `hass` on every event. Returns true when `state` may have changed. */
  setHass(hass: Hass): boolean {
    const before = this.#hass;
    this.#hass = hass;
    const changed = (id: string): boolean => entityOf(before, id) !== entityOf(hass, id);
    const connectionChanged = (before.connected !== false) !== this.connected;
    const moved = this.#entities.some(changed) || usesFahrenheit(before) !== usesFahrenheit(hass);
    if (moved) this.#reported = toState(this.#config, hass, this.#reported);
    if (!this.connected) return this.#cancelAll() || moved || connectionChanged;
    for (const [field, { job, value, past }] of this.#intents) {
      const { entity } = job.step;
      if (!changed(entity)) continue;
      if (!isReachable(entityOf(hass, entity))) this.#cancel(job, 'unavailable');
      else if (job.sent) {
        const now = readField(this.#reported, field);
        if (meets(now, value) || ![...past].some((old) => meets(now, old))) this.#intents.delete(field);
      }
    }
    return moved || connectionChanged;
  }

  /**
   * Switches go out at once, so a slow device never holds up its opposite command. Levels wait
   * for the device, and only the newest waiting one is kept. `state` is updated before this returns.
   */
  send(command: Command): Promise<Outcome> {
    if (this.#disposed || !this.connected) return Promise.resolve('waiting');
    const steps = planCommand(this.#config, this.#hass, this.state, command);
    if (!steps) return Promise.resolve('unavailable');
    const jobs: Promise<Outcome>[] = [];
    for (const step of steps) jobs.push(this.#start(step, step.independent ? undefined : jobs.at(-1)).done);
    this.#onChange();
    if (steps[0]?.independent) return Promise.all(jobs).then(all => all.find(outcome => outcome !== 'sent') ?? 'sent');
    return jobs.at(-1) ?? Promise.resolve('sent');
  }

  /** Drops everything not sent yet. Call when the card goes away or gets another config. */
  dispose(): void {
    this.#disposed = true;
    this.#cancelAll();
  }

  #start(step: Step, after?: Promise<Outcome>): Job {
    const job = new Job(step);
    const replaced = step.wants.map(([field]) => this.#intents.get(field));
    for (const intent of replaced) {
      if (!intent) continue;
      intent.job.heir = job;
      if (!intent.job.sent) this.#drop(intent.job);
    }
    step.wants.forEach(([field, value], index) => {
      const previous = replaced[index];
      const past = new Set([...(previous?.past ?? []), previous ? previous.value : readField(this.#reported, field)]);
      this.#intents.set(field, { job, value, past });
    });
    this.#expireIn(job, WAIT_MS);
    job.done = this.#run(job, after);
    return job;
  }

  async #run(job: Job, after?: Promise<Outcome>): Promise<Outcome> {
    if (after) {
      const outcome = await Promise.race([after, job.over]);
      if (outcome && outcome !== 'sent' && this.#cancel(job, outcome)) this.#onChange();
    }
    while (!job.step.urgent && !job.heir && !job.fate) {
      const busy = [...this.#active].filter(({ step }) => step.entity === job.step.entity);
      if (!busy.length) break;
      await Promise.race([job, ...busy].map(({ over }) => over));
    }
    if (job.heir || job.fate) return job.settle(job.fate ?? 'sent');

    job.sent = true;
    this.#active.add(job);
    this.#expireIn(job, WAIT_MS);
    const { domain, service, data } = job.step.call;
    try {
      await this.#hass.callService(domain, service, data);
    } catch {
      if (this.#drop(job)) this.#onChange();
      return job.settle(this.connected && !this.#disposed ? 'rejected' : 'waiting');
    }
    clearTimeout(job.timer);
    this.#active.delete(job);
    job.release();
    if ([...this.#intents.values()].some((intent) => intent.job === job)) this.#expireIn(job, INTENT_MS);
    return 'sent';
  }

  #expireIn(job: Job, delay: number): void {
    clearTimeout(job.timer);
    job.timer = setTimeout(() => {
      if (this.#cancel(job, 'waiting')) this.#onChange();
    }, delay);
  }

  /** Gives up a job. Once sent it cannot be recalled, but it no longer affects `state`. */
  #cancel(job: Job, outcome: Outcome): boolean {
    if (!job.sent) job.fate ??= outcome;
    return this.#drop(job);
  }

  #cancelAll(): boolean {
    const jobs = new Set([...this.#active, ...[...this.#intents.values()].map(({ job }) => job)]);
    return [...jobs].filter((job) => this.#cancel(job, 'waiting')).length > 0;
  }

  /** Returns true when `state` lost something. */
  #drop(job: Job): boolean {
    clearTimeout(job.timer);
    this.#active.delete(job);
    job.release();
    const fields = [...this.#intents].filter(([, intent]) => intent.job === job).map(([field]) => field);
    for (const field of fields) this.#intents.delete(field);
    return fields.length > 0;
  }
}
