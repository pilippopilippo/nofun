//
// Ride: the numbers that matter while riding, big
//
// Power (3 s) next to the target, the zone band (where the ERG target and the power sit
// inside the zone), interval time left with progress, cadence with its target, heart rate,
// the interval's average power, normalized power and average cadence, what comes next.
// The DOM is built once; updates only touch text and a few styles, several times a second.
//

import { xf } from '../functions.js';
import { intervalStarts, workoutPosition } from './workout-graph.js';
import { keep } from '../ride-keep.js';

const MODE_ERG = 'erg';
const MODE_SLOPE = 'slope';
const MODE_RESISTANCE = 'resistance';

const mmss = (seconds) => {
    if(!Number.isFinite(seconds) || seconds < 0) return '–:––';
    const s = Math.round(seconds);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
};
const watts = (share, ftp) => (share > 0 && share < 9 ? Math.round(share * ftp) : Math.round(share));
const esc = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const num = (value) => (Number.isFinite(value) && value > 0 ? String(Math.round(value)) : '–');

// the next interval (warm-ups and cool-downs are made of many short steps: the next step
// would change every few seconds): { seconds, text }
function nextInterval(workout, intervalIndex, ftp) {
    const next = workout?.intervals?.[intervalIndex + 1];
    if(!next) return null;
    const steps = next.steps ?? [];
    const first = steps[0];
    const last = steps[steps.length - 1];
    const time = mmss(next.duration);
    if(!first) return { seconds: next.duration, text: time };
    if(Number.isFinite(first.slope) && !(first.power > 0)) return { seconds: next.duration, text: `${time} at slope ${first.slope}%` };
    if(!(first.power > 0)) return { seconds: next.duration, text: `${time} free ride` };
    const from = watts(first.power, ftp);
    const to = watts(last.power, ftp);
    return { seconds: next.duration, text: from === to ? `${time} at ${from} W` : `${time} from ${from} to ${to} W` };
}

// normalized power of 1 s samples: the 30 s rolling average, to the fourth power, averaged,
// fourth root. In the first 30 s of an interval the rolling average covers the seconds there
// are, so a short interval has a value too.
const NP_WINDOW = 30;
function normalizedPower(samples) {
    if(!samples?.length) return 0;
    let sum = 0;
    let total = 0;
    for(let i = 0; i < samples.length; i++) {
        sum += samples[i];
        if(i >= NP_WINDOW) sum -= samples[i - NP_WINDOW];
        total += (sum / Math.min(i + 1, NP_WINDOW)) ** 4;
    }
    return (total / samples.length) ** 0.25;
}

// position (0..1) of a value on a scale that shows the zone with some room on both sides
function scale(range, target) {
    const [lo, hi] = range ?? [target * 0.9, target * 1.1];
    const pad = Math.max((hi - lo) * 0.5, 10);
    const min = lo - pad;
    const max = hi + pad;
    return (value) => Math.min(1, Math.max(0, (value - min) / (max - min)));
}

const TEMPLATE = `
    <p class="nf-paused" data-v="paused" role="status" hidden></p>
    <section class="nf-hero" aria-label="Riding">
        <div class="nf-hero-card nf-hero-power">
            <div class="nf-hero-row">
                <div>
                    <p class="nf-hero-label">Power, 3 s</p>
                    <p class="nf-hero-big"><span data-v="power">–</span><span class="nf-hero-unit"> W</span></p>
                </div>
                <div class="nf-hero-target">
                    <p class="nf-hero-label" data-v="target-label">Target</p>
                    <p class="nf-hero-target-value" data-v="target">–</p>
                    <p class="nf-hero-label" data-v="target-note"></p>
                    <button type="button" class="nf-hero-label nf-follow" data-action="follow" data-v="follow" hidden></button>
                </div>
            </div>
            <div class="nf-band" data-v="band" hidden>
                <div class="nf-band-track"><div class="nf-band-zone" data-v="zone"></div><div class="nf-band-target" data-v="mark"></div><div class="nf-band-power" data-v="dot"></div></div>
                <p class="nf-band-labels"><span data-v="lo"></span><span data-v="band-note"></span><span data-v="hi"></span></p>
            </div>
        </div>
        <div class="nf-hero-card">
            <p class="nf-hero-label">Interval left</p>
            <p class="nf-hero-mid" data-v="left">–:––</p>
            <div class="nf-progress"><div data-v="progress"></div></div>
            <div class="nf-lap-stats" aria-label="This interval">
                <p><span class="nf-hero-label" title="Average power"><span class="nf-long">Average</span><span class="nf-short">Avg</span></span><span class="nf-lap-value"><strong data-v="lap">–</strong><span class="nf-lap-unit"> W</span></span></p>
                <p><span class="nf-hero-label" title="Normalized power">NP</span><span class="nf-lap-value"><strong data-v="lap-np">–</strong><span class="nf-lap-unit"> W</span></span></p>
                <p><span class="nf-hero-label" title="Average cadence"><span class="nf-long">Cadence</span><span class="nf-short">Cad</span></span><span class="nf-lap-value"><strong data-v="lap-cadence">–</strong><span class="nf-lap-unit"> rpm</span></span></p>
            </div>
        </div>
        <div class="nf-hero-card nf-hero-pair">
            <div>
                <p class="nf-hero-label">Cadence</p>
                <p class="nf-hero-mid"><span data-v="cadence">–</span><span class="nf-hero-unit"> rpm</span></p>
                <p class="nf-hero-label" data-v="cadence-target"></p>
            </div>
            <div>
                <p class="nf-hero-label" title="Heart rate"><span class="nf-long">Heart rate</span><span class="nf-short">HR</span></p>
                <p class="nf-hero-mid"><span data-v="hr">–</span><span class="nf-hero-unit"> bpm</span></p>
            </div>
        </div>
    </section>
    <div class="nf-hero-foot">
        <p class="nf-more"><span class="nf-time">Elapsed <strong data-v="elapsed">0:00</strong></span><span class="nf-time" data-v="left-line" hidden>Left <strong data-v="workout-left">–</strong></span><span class="nf-more-sd"><span class="nf-more-label">Speed </span><strong data-v="speed">–</strong> km/h</span><span class="nf-more-sd"><span class="nf-more-label">Distance </span><strong data-v="distance">–</strong> km</span><span><span class="nf-more-label">Energy </span><strong data-v="kcal">–</strong> kcal</span></p>
        <p class="nf-upnext" data-v="next-line" hidden>Up next <strong data-v="next"></strong></p>
        <div class="nf-steps-nav">
            <button type="button" class="nf-btn" data-action="back" aria-label="Back to the start of the previous interval"><svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M4 3v12M15 3L7 9l8 6z" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"></path></svg><span class="nf-btn-text">Previous</span></button>
            <button type="button" class="nf-btn" data-action="skip" aria-label="Skip to the next interval"><span class="nf-btn-text">Skip</span><svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M14 3v12M3 3l8 6-8 6z" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"></path></svg></button>
        </div>
    </div>`;

class NofunRideHero extends HTMLElement {
    connectedCallback() {
        this.abortController = new AbortController();
        const signal = { signal: this.abortController.signal };
        this.innerHTML = TEMPLATE;
        this.v = Object.fromEntries([...this.querySelectorAll('[data-v]')].map((e) => [e.dataset.v, e]));
        this.s = {
            power: 0, target: 0, mode: MODE_ERG, slope: 0, resistance: 0, range: null, ftp: 0,
            workout: null, intervalIndex: 0, lapTime: NaN,
            power1s: 0, watchStatus: 'stopped', lapSamples: [],
            own: 0, hold: false, workoutTarget: 0, workoutStatus: 'stopped', autoPaused: false,
        };
        const on = (event, key, after) => xf.sub(event, (value) => { this.s[key] = value; after.call(this); }, signal);
        on('db:power3s', 'power', this.drawPower);
        on('db:powerTarget', 'target', this.drawTarget);
        on('db:mode', 'mode', this.drawTarget);
        on('db:slopeTarget', 'slope', this.drawTarget);
        on('db:resistanceTarget', 'resistance', this.drawTarget);
        on('nofun:power-range', 'range', this.drawTarget);
        // the rider's own target (-/+ until the next interval), Hold, and what the workout asks
        on('db:powerOverride', 'own', this.drawTarget);
        on('db:lock', 'hold', this.drawTarget);
        on('db:workoutPowerTarget', 'workoutTarget', this.drawTarget);
        on('db:workoutStatus', 'workoutStatus', this.drawLeft);
        on('db:ftp', 'ftp', this.drawNext);
        on('db:workout', 'workout', this.drawNext);
        on('db:intervalIndex', 'intervalIndex', this.drawNext);
        on('db:lapTime', 'lapTime', this.drawLap);
        xf.sub('db:powerLap', (v) => { this.v.lap.textContent = num(v); }, signal);
        xf.sub('db:cadenceLap', (v) => { this.v['lap-cadence'].textContent = num(v); }, signal);
        // normalized power of this interval: one sample a second while the timer runs, a new
        // interval (or a lap) starts again, like the interval average
        xf.sub('db:power1s', (v) => { this.s.power1s = v; }, signal);
        xf.sub('db:watchStatus', (v) => { this.s.watchStatus = v; this.drawLeft(); this.drawPaused(); }, signal);
        on('nofun:auto-paused', 'autoPaused', this.drawPaused);
        xf.sub('watch:lap', () => { this.s.lapSamples = []; this.drawNp(); }, signal);
        // the interval's samples (NP) survive a reload (ride-keep.js)
        keep('hero', { save: () => this.s.lapSamples, load: (samples) => { this.s.lapSamples = Array.isArray(samples) ? samples : []; this.drawNp(); } });
        xf.sub('db:cadence', (v) => { this.v.cadence.textContent = num(v); }, signal);
        xf.sub('db:cadenceTarget', (v) => { this.v['cadence-target'].textContent = v > 0 ? `Target ${Math.round(v)}` : ''; }, signal);
        xf.sub('db:heartRate', (v) => { this.v.hr.textContent = num(v); }, signal);
        this.addEventListener('click', (e) => {
            const action = e.target.closest('[data-action]')?.dataset.action;
            if(action === 'skip') xf.dispatch('ui:watchLap');
            if(action === 'back') xf.dispatch('ui:watchBack');
            if(action === 'follow') xf.dispatch('nofun:follow-workout');
        }, signal);
        xf.sub('db:elapsed', (v) => {
            this.v.elapsed.textContent = mmss(v || 0);
            if(this.s.watchStatus !== 'started' || !(v > 0)) return;
            this.s.lapSamples.push(Math.max(0, this.s.power1s || 0));
            this.drawNp();
        }, signal);
        xf.sub('db:speed', (v) => { this.v.speed.textContent = v > 0 ? (v * 3.6).toFixed(1) : '–'; }, signal);   // m/s
        xf.sub('db:distance', (v) => { this.v.distance.textContent = v > 0 ? (v / 1000).toFixed(1) : '–'; }, signal); // m
        xf.sub('db:kcal', (v) => { this.v.kcal.textContent = num(v); }, signal);
    }
    disconnectedCallback() {
        this.abortController?.abort();
    }
    drawPower() {
        this.v.power.textContent = num(this.s.power);
        // 4 digits (a sprint): a step smaller, so the power and its target stay side by side
        this.v.power.classList.toggle('nf-long', this.s.power >= 999.5);
        this.drawBand();
    }
    drawTarget() {
        const { mode, target, slope, resistance, range } = this.s;
        this.v.target.classList.remove('nf-long');
        if(mode === MODE_SLOPE) {
            this.v['target-label'].textContent = 'Slope';
            this.v.target.textContent = `${Number(slope ?? 0).toFixed(1)}%`;
            this.v['target-note'].textContent = 'You set the power with gears and legs';
        } else if(mode === MODE_RESISTANCE) {
            this.v['target-label'].textContent = 'Resistance';
            this.v.target.textContent = num(resistance);
            this.v['target-note'].textContent = 'You set the power with gears and legs';
        } else {
            const { own, hold } = this.s;
            this.v['target-label'].textContent = hold ? 'Held' : own > 0 ? 'Your target' : 'Target';
            this.v.target.textContent = target > 0 ? `${Math.round(target)} W` : '–';
            this.v.target.classList.toggle('nf-long', target >= 999.5);
            this.v['target-note'].textContent = range ? 'ERG · inside the zone' : (target > 0 ? 'ERG' : '');
        }
        this.drawFollow();
        this.drawBand();
    }
    // the rider took the target over (-/+ or Hold): one tap gives it back to the workout. It
    // takes the place of the note, so the card keeps its height.
    drawFollow() {
        const { own, hold, workoutTarget, workoutStatus } = this.s;
        const show = hold || (own > 0 && workoutStatus === 'started');
        this.v.follow.hidden = !show;
        this.v['target-note'].hidden = show;
        if(!show) return;
        const watts = workoutTarget > 0 ? `${Math.round(workoutTarget)} W` : '';
        this.v.follow.textContent = watts ? `↺ Workout ${watts}` : '↺ Follow the workout';
        this.v.follow.setAttribute('aria-label', `Back to the workout's target${watts ? `, ${watts}` : ''}${hold ? ' (ends Hold)' : ''}`);
    }
    // paused: by auto pause (it goes on when you pedal) or by you (▶ to go on)
    drawPaused() {
        const paused = this.s.watchStatus === 'paused';
        this.v.paused.hidden = !paused;
        if(paused) this.v.paused.textContent = this.s.autoPaused ? 'Paused: you stopped pedalling · pedal to go on' : 'Paused · ▶ to go on';
    }
    // the whole workout: what is left of it (the total before the start; nothing on a free ride)
    drawLeft() {
        const { workout, intervalIndex, lapTime, workoutStatus, watchStatus } = this.s;
        const intervals = workout?.intervals ?? [];
        const total = intervals.reduce((sum, i) => sum + (i?.duration ?? 0), 0);
        let left = NaN;
        if(total > 0 && workoutStatus === 'started') {
            const at = workoutPosition(intervals, intervalStarts(intervals), intervalIndex, lapTime);
            if(at >= 0) left = total - at;
        } else if(total > 0 && watchStatus === 'stopped') {
            left = total;
        }
        this.v['left-line'].hidden = !Number.isFinite(left);
        if(Number.isFinite(left)) this.v['workout-left'].textContent = mmss(Math.max(0, left));
    }
    drawBand() {
        const { mode, target, power, range } = this.s;
        const show = mode === MODE_ERG && target > 0;
        this.v.band.hidden = !show;
        if(!show) return;
        const at = scale(range, target);
        const [lo, hi] = range ?? [target, target];
        this.v.zone.style.left = `${at(lo) * 100}%`;
        this.v.zone.style.width = `${Math.max(0.5, (at(hi) - at(lo)) * 100)}%`;
        this.v.mark.style.left = `${at(target) * 100}%`;
        this.v.dot.style.left = `${at(power) * 100}%`;
        this.v.dot.hidden = !(power > 0);
        this.v.lo.textContent = range ? `${lo} W` : '';
        this.v.hi.textContent = range ? `${hi} W` : '';
        const ridersOwn = this.s.hold || this.s.own > 0;
        this.v['band-note'].textContent = !range ? '' : ridersOwn ? 'The zone of the workout: your target stays put' : 'The target moves inside the zone with your cadence';
    }
    drawNp() {
        this.v['lap-np'].textContent = num(normalizedPower(this.s.lapSamples));
    }
    drawLap() {
        this.drawLeft();
        const { lapTime, workout, intervalIndex } = this.s;
        this.v.left.textContent = mmss(lapTime);
        const duration = workout?.intervals?.[intervalIndex]?.duration;
        const done = duration > 0 && Number.isFinite(lapTime) ? 1 - lapTime / duration : 0;
        this.v.progress.style.width = `${Math.min(100, Math.max(0, done * 100))}%`;
    }
    drawNext() {
        const next = nextInterval(this.s.workout, this.s.intervalIndex, this.s.ftp);
        this.v['next-line'].hidden = !next;
        if(next) {
            // on phones a ramp reads "10:00 300→400 W" (the long form takes a line of its own)
            const short = next.text.replace(/from (\d+) to (\d+) W$/, '$1→$2 W');
            this.v.next.innerHTML = short === next.text ? esc(next.text) :
                `<span class="nf-long">${esc(next.text)}</span><span class="nf-short">${esc(short)}</span>`;
        }
        this.drawLap();
    }
}

customElements.define('nofun-ride-hero', NofunRideHero);

export { NofunRideHero, nextInterval, mmss, scale, normalizedPower };
