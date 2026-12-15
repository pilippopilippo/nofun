//
// Create: a workout, interval by interval
//
// Each interval has a duration, a power (in watts or in % of FTP: the rider picks), and if
// wanted a range of power, a ramp to another power, a cadence, or a slope instead of power.
// The workout is saved as % of FTP, like every workout in the library, so its watts follow the
// FTP after a test; the editor shows both, watts and %.
//
// A range (from–to) is written as PowerRangeLow/PowerRangeHigh, like the plans of timecrunchy:
// in ERG the target starts at the power (the middle of the range when no power is given) and
// moves inside the range with the cadence (range-erg.js). A range does not go with a ramp.
//
// Save puts it in Workouts (under Yours) through the same path as an uploaded .zwo; Download
// gives the .zwo. The profile and the total time follow every change. Edit, on one of your
// workouts in Library, opens it here: Save changes puts the new version in its place, Save as
// new keeps both.
//
// Auuki's editor asked for power in % only (typing 150 meant 150 %), started every interval
// at 0 %, removed only the last interval whatever was selected, and its Save kept the
// intervals of rows removed before.
//

import { xf } from '../functions.js';
import { zwo } from '../workouts/zwo.js';
import { fileHandler } from '../file.js';
import { profilePaths } from './ride-flow.js';

const UNIT_KEY = 'nofun:editor-unit';
const RAMP_STEP = 10; // seconds, like the ramps read from a .zwo
const CATEGORIES = ['Recovery', 'Endurance', 'Tempo', 'Sweet spot', 'Threshold', 'VO2 max', 'Anaerobic', 'Sprint', 'Test'];
const RANGE_NOTE = 'A range lets ERG follow your cadence: 5 rpm over the interval\'s (90 if none) adds 5 W, 5 rpm under takes 5 W off.';
const DEFAULT_ROW = { duration: 300, power: 0.6, rangeLow: null, rangeHigh: null, ramp: null, cadence: null, slope: null };

const esc = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const round = (value, digits = 3) => Math.round(value * 10 ** digits) / 10 ** digits;

// ------------------------------------------------------------------------------- values
// "5" or "5m" = 5 minutes, "1.5" = 90 s, "90s", "5:30", "1:05:00" -> seconds; NaN if not a time
function parseDuration(text) {
    const t = String(text ?? '').trim().toLowerCase().replace(',', '.');
    let m;
    let seconds = NaN;
    if((m = t.match(/^(\d+)\s*(s|sec)$/))) seconds = Number(m[1]);
    else if((m = t.match(/^(\d+(?:\.\d+)?)\s*(m|min)?$/))) seconds = Math.round(Number(m[1]) * 60);
    else if((m = t.match(/^(\d+):([0-5]?\d)$/))) seconds = Number(m[1]) * 60 + Number(m[2]);
    else if((m = t.match(/^(\d+):([0-5]?\d):([0-5]?\d)$/))) seconds = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
    return seconds > 0 ? seconds : NaN;
}

function formatDuration(seconds) {
    if(!(seconds > 0)) return '';
    const s = Math.round(seconds);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

// power typed in the chosen unit ('w' or 'pct'); "150 W" or "60%" say their own unit.
// -> share of FTP (0.6), NaN if not a power (or watts without an FTP), null if empty
function parsePower(text, unit, ftp) {
    const t = String(text ?? '').trim().toLowerCase().replace(',', '.');
    if(t === '') return null;
    const m = t.match(/^(\d+(?:\.\d+)?)\s*(w|%)?$/);
    if(!m) return NaN;
    const value = Number(m[1]);
    const inWatts = m[2] ? m[2] === 'w' : unit === 'w';
    if(inWatts) return ftp > 0 ? round(value / ftp) : NaN;
    return round(value / 100);
}

// a share of FTP in the unit shown: '150' (W) or '60' (%)
function formatPower(share, unit, ftp) {
    if(!Number.isFinite(share)) return '';
    if(unit === 'w') return ftp > 0 ? String(Math.round(share * ftp)) : '';
    return String(round(share * 100, 1));
}

// the same power in the other unit, for the hint under the field
function otherUnit(share, unit, ftp) {
    if(!Number.isFinite(share)) return '';
    if(unit === 'w') return `${Math.round(share * 100)}% FTP`;
    return ftp > 0 ? `${Math.round(share * ftp)} W` : '';
}

// the same range in the other unit: '48–74% FTP' or '115–186 W'
function otherRange(low, high, unit, ftp) {
    if(!Number.isFinite(low) || !Number.isFinite(high)) return '';
    if(unit === 'w') return `${Math.round(low * 100)}–${Math.round(high * 100)}% FTP`;
    return ftp > 0 ? `${Math.round(low * ftp)}–${Math.round(high * ftp)} W` : '';
}

function parseNumber(text, { min, max, integer = false } = {}) {
    const t = String(text ?? '').trim().replace(',', '.');
    if(t === '') return null;
    if(!/^-?\d+(\.\d+)?$/.test(t)) return NaN;
    const value = Number(t);
    if(integer && !Number.isInteger(value)) return NaN;
    if(value < min || value > max) return NaN;
    return value;
}

// ------------------------------------------------------------------------------- workout
// a row's range, when both ends are powers and the first is the lower
function hasRange(row) {
    return Number.isFinite(row.rangeLow) && Number.isFinite(row.rangeHigh) && row.rangeLow < row.rangeHigh;
}
function rangeMiddle(row) {
    return round((row.rangeLow + row.rangeHigh) / 2);
}
// the power an interval starts at: the one given, or the middle of its range
function startPower(row) {
    return row.power == null && hasRange(row) ? rangeMiddle(row) : row.power;
}

// a row -> an interval (Auuki's shape: { duration, steps }); a ramp is steps of RAMP_STEP
// seconds from the power to the ramp's end, the last step takes what is left
function rowToInterval(row) {
    const extra = (step) => {
        if(Number.isFinite(row.cadence)) step.cadence = row.cadence;
        return step;
    };
    if(Number.isFinite(row.slope)) {
        return { duration: row.duration, steps: [extra({ duration: row.duration, slope: row.slope })] };
    }
    const isRamp = Number.isFinite(row.ramp) && row.ramp !== row.power;
    if(!isRamp) {
        const step = { duration: row.duration, power: startPower(row) };
        if(hasRange(row)) {
            step.powerrangelow = row.rangeLow;
            step.powerrangehigh = row.rangeHigh;
        }
        return { duration: row.duration, steps: [extra(step)] };
    }
    const count = Math.max(2, Math.floor(row.duration / RAMP_STEP));
    const steps = [];
    for(let i = 0; i < count; i++) {
        const duration = i < count - 1 ? RAMP_STEP : row.duration - RAMP_STEP * (count - 1);
        steps.push(extra({ duration, power: round(row.power + (row.ramp - row.power) * i / (count - 1)) }));
    }
    return { duration: row.duration, steps };
}

// what is wrong with a row, in words; [] when it can be ridden
function rowErrors(row) {
    const errors = [];
    if(!(row.duration > 0)) errors.push(['duration', 'the duration is minutes, or m:ss like 5:30']);
    if(!Number.isFinite(row.slope)) {
        const low = row.rangeLow ?? null;
        const high = row.rangeHigh ?? null;
        const rangeGiven = low !== null || high !== null;
        // with a range the power can be left empty: it starts in the middle (a range not
        // finished yet says so below)
        if(!Number.isFinite(startPower(row)) && !(row.power == null && rangeGiven)) {
            errors.push(['power', 'the power is a number, in watts or in % of FTP']);
        }
        if(Number.isNaN(low)) errors.push(['rangeLow', 'the range\'s start is not a power']);
        if(Number.isNaN(high)) errors.push(['rangeHigh', 'the range\'s end is not a power']);
        if(low === null && high !== null) errors.push(['rangeLow', 'a range has two powers, from and to']);
        if(high === null && low !== null) errors.push(['rangeHigh', 'a range has two powers, from and to']);
        if(Number.isFinite(low) && Number.isFinite(high) && low >= high) errors.push(['rangeHigh', 'a range goes from a lower power to a higher one']);
        if(hasRange(row) && Number.isFinite(row.power) && (row.power < row.rangeLow || row.power > row.rangeHigh)) {
            errors.push(['power', 'the power is outside its range']);
        }
        if(Number.isNaN(row.ramp)) errors.push(['ramp', 'the ramp\'s end is not a power']);
        else if(Number.isFinite(row.ramp) && row.ramp !== row.power && rangeGiven) {
            errors.push(['ramp', 'a ramp has no range: leave one of them empty']);
        }
    }
    if(Number.isNaN(row.slope)) errors.push(['slope', 'the slope is a % from -20 to 20']);
    if(Number.isNaN(row.cadence)) errors.push(['cadence', 'the cadence is rpm from 30 to 150']);
    return errors;
}

function buildWorkout({ name, category, description, rows }) {
    const intervals = rows.map(rowToInterval);
    return {
        meta: {
            name: (name ?? '').trim() || 'My workout',
            author: 'You',
            category: (category ?? '').trim() || 'Custom',
            description: (description ?? '').trim(),
            duration: intervals.reduce((sum, i) => sum + i.duration, 0),
        },
        intervals,
    };
}

function toZwo(workout) {
    return zwo.write(zwo.fromInterval(workout));
}

// ------------------------------------------------------------------------------- editing
// a workout of the library can be edited when every step has a duration (not a course)
function isEditable(workout) {
    const intervals = workout?.intervals;
    return Array.isArray(intervals) && intervals.length > 0 &&
        intervals.every((i) => i?.duration > 0 && i.steps?.length && i.steps.every((st) => st.duration > 0));
}

// an interval read from a .zwo -> a row: one step is steady, several go from the first power
// to the last (a ramp); a slope that is not a flat free ride wins over power, as when riding;
// watts written in the file (Power="180") become a share of the FTP
function intervalToRow(interval, ftp) {
    const steps = interval.steps;
    const first = steps[0];
    const last = steps[steps.length - 1];
    const share = (p) => (!Number.isFinite(p) ? NaN : p > 9 ? (ftp > 0 ? round(p / ftp) : NaN) : p);
    const row = { duration: interval.duration, power: NaN, rangeLow: null, rangeHigh: null, ramp: null, cadence: null, slope: null };
    if(first.cadence > 0) row.cadence = Math.round(first.cadence);
    if(Number.isFinite(first.slope) && (first.slope !== 0 || !(first.power > 0))) {
        row.slope = first.slope;
        return row;
    }
    row.power = share(first.power ?? 0);
    const end = share(last.power);
    if(steps.length > 1 && Number.isFinite(end) && end !== row.power) {
        row.ramp = end;
        return row;
    }
    // a range (PowerRangeLow/High, in shares or watts); the power comes back as saved, also
    // when it was the middle of the range Create gave to an empty field
    const low = share(Number(first.powerrangelow));
    const high = share(Number(first.powerrangehigh));
    if(Number.isFinite(low) && Number.isFinite(high) && low < high) {
        row.rangeLow = low;
        row.rangeHigh = high;
    }
    return row;
}

// { meta, rows, messages: whether its text messages would be lost on save }
function workoutToEditable(workout, ftp) {
    return {
        meta: {
            name: workout.meta?.name ?? '',
            category: workout.meta?.category ?? '',
            description: workout.meta?.description ?? '',
        },
        rows: workout.intervals.map((interval) => intervalToRow(interval, ftp)),
        messages: workout.intervals.some((i) => i.steps.some((st) => st.messages?.length)),
    };
}

// ------------------------------------------------------------------------------- view
function loadUnit() {
    try { return localStorage.getItem(UNIT_KEY); } catch(e) { return null; }
}
function saveUnit(unit) {
    try { localStorage.setItem(UNIT_KEY, unit); } catch(e) { /* a preference only */ }
}

class WorkoutEditor extends HTMLElement {
    connectedCallback() {
        this.abortController = new AbortController();
        const signal = { signal: this.abortController.signal };
        this.ftp = 0;
        this.unit = loadUnit() ?? 'w';
        this.library = [];
        this.fresh();
        this.render();

        // Library: Edit on one of your workouts (library-views.js)
        xf.sub('db:workouts', (workouts) => { this.library = workouts ?? []; }, signal);
        xf.sub('nofun:workout-edit', (id) => this.edit(id), signal);

        xf.sub('db:ftp', (ftp) => {
            this.ftp = ftp > 0 ? ftp : 0;
            this.renderRows();
            this.renderUnit();
            this.renderSummary();
        }, signal);
        this.addEventListener('input', (e) => this.onInput(e), signal);
        this.addEventListener('change', (e) => this.onChange(e), signal);
        this.addEventListener('click', (e) => this.onClick(e), signal);
    }
    disconnectedCallback() {
        this.abortController?.abort();
        clearTimeout(this.clearTimer);
    }
    fresh() {
        this.meta = { name: '', category: '', description: '' };
        this.rows = [{ ...DEFAULT_ROW }];
        this.editing = null;      // { id, name, messages } while editing a saved workout
    }
    edit(id) {
        const workout = this.library.find((w) => w.id === id);
        if(!workout) return;
        if(!isEditable(workout)) {
            this.fresh();
            this.render();
            this.say(`“${workout.meta?.name ?? 'This workout'}” is a course, not intervals: it can't be edited here.`, true);
            return;
        }
        const { meta, rows, messages } = workoutToEditable(workout, this.ftp);
        this.meta = meta;
        this.rows = rows;
        this.editing = { id, name: meta.name, messages };
        this.render();
        window.scrollTo({ top: 0 });
    }
    say(text, error = false) {
        const message = this.querySelector('[data-v="message"]');
        if(!message) return;
        message.textContent = text;
        message.className = error ? 'nf-cr-message nf-cr-error' : 'nf-cr-message';
    }
    shownUnit() {
        return this.ftp > 0 ? this.unit : 'pct';
    }

    // ----------------------------------------------------------------- events
    onInput(e) {
        const el = e.target;
        if(el.name in this.meta) {
            this.meta[el.name] = el.value;
            return;
        }
        const li = el.closest('[data-row]');
        if(!li) return;
        const row = this.rows[Number(li.dataset.row)];
        const unit = this.shownUnit();
        if(el.name === 'duration') row.duration = parseDuration(el.value);
        if(el.name === 'power') row.power = parsePower(el.value, unit, this.ftp);
        if(el.name === 'rangeLow') row.rangeLow = parsePower(el.value, unit, this.ftp);
        if(el.name === 'rangeHigh') row.rangeHigh = parsePower(el.value, unit, this.ftp);
        if(el.name === 'ramp') row.ramp = parsePower(el.value, unit, this.ftp);
        if(el.name === 'cadence') row.cadence = parseNumber(el.value, { min: 30, max: 150, integer: true });
        if(el.name === 'slope') row.slope = parseNumber(el.value, { min: -20, max: 20 });
        this.renderRowState(li, row);
        this.renderSummary();
    }
    onChange(e) {
        // a duration reads back tidy once the field is left: "5" becomes "5:00"
        if(e.target.name === 'duration') {
            const row = this.rows[Number(e.target.closest('[data-row]').dataset.row)];
            if(row.duration > 0) e.target.value = formatDuration(row.duration);
        }
    }
    onClick(e) {
        const button = e.target.closest('[data-action]');
        if(!button) return;
        const action = button.dataset.action;
        const index = Number(button.closest('[data-row]')?.dataset.row);
        if(action === 'unit') {
            this.unit = button.dataset.unit;
            saveUnit(this.unit);
            this.renderUnit();
            this.renderRows();
        }
        if(action === 'add') {
            const last = this.rows[this.rows.length - 1];
            this.rows.push(last ? { ...last } : { ...DEFAULT_ROW });
            this.renderRows(this.rows.length - 1);
        }
        if(action === 'duplicate') {
            this.rows.splice(index + 1, 0, { ...this.rows[index] });
            this.renderRows(index + 1);
        }
        if(action === 'delete') {
            this.rows.splice(index, 1);
            this.renderRows(Math.min(index, this.rows.length - 1));
        }
        if(action === 'up' && index > 0) {
            [this.rows[index - 1], this.rows[index]] = [this.rows[index], this.rows[index - 1]];
            this.renderRows(index - 1, 'up');
        }
        if(action === 'down' && index < this.rows.length - 1) {
            [this.rows[index + 1], this.rows[index]] = [this.rows[index], this.rows[index + 1]];
            this.renderRows(index + 1, 'down');
        }
        if(action === 'save') this.save();
        if(action === 'save-new') this.save({ asNew: true });
        if(action === 'download') this.download();
        // Start over (Stop editing) throws the changes away: a second tap within 4 s confirms it
        if(action === 'clear') {
            if(button.dataset.armed !== 'true') {
                const label = button.textContent;
                button.dataset.armed = 'true';
                button.textContent = this.editing ? 'Tap again to discard' : 'Tap again to clear';
                clearTimeout(this.clearTimer);
                this.clearTimer = setTimeout(() => {
                    button.dataset.armed = 'false';
                    button.textContent = label;
                }, 4000);
                return;
            }
            clearTimeout(this.clearTimer);
            this.fresh();
            this.render();
        }
        if(['add', 'duplicate', 'delete', 'up', 'down'].includes(action)) this.renderSummary();
    }

    // ----------------------------------------------------------------- save
    // the workout, or null after showing what to fix
    checked() {
        const message = this.querySelector('[data-v="message"]');
        if(!this.rows.length) {
            message.textContent = 'Add at least one interval.';
            message.className = 'nf-cr-message nf-cr-error';
            return null;
        }
        const index = this.rows.findIndex((row) => rowErrors(row).length);
        if(index >= 0) {
            const [[field, words]] = rowErrors(this.rows[index]);
            message.textContent = `Interval ${index + 1}: ${words}.`;
            message.className = 'nf-cr-message nf-cr-error';
            this.querySelector(`[data-row="${index}"] [name="${field}"]`)?.focus();
            return null;
        }
        return buildWorkout({ ...this.meta, rows: this.rows });
    }
    // a new workout, or (editing) the new version in place of the old one
    save({ asNew = false } = {}) {
        const workout = this.checked();
        if(!workout) return;
        const text = toZwo(workout);
        const replacing = this.editing && !asNew ? this.editing.id : null;
        if(replacing) {
            xf.dispatch('ui:workout:replace', { id: replacing, zwo: text });
        } else {
            xf.dispatch('ui:workout:upload', [new File([text], `${workout.meta.name}.zwo`, { type: 'application/xml' })]);
        }
        // Library goes back to Workouts and shows Yours (library-views.js)
        xf.dispatch('nofun:workout-saved', workout.meta.name);
        this.fresh();
        this.render();
        this.say(replacing ? `“${workout.meta.name}” is updated in your Workouts.` : `“${workout.meta.name}” is in your Workouts.`);
    }
    download() {
        const workout = this.checked();
        if(!workout) return;
        fileHandler.download()(toZwo(workout), `${workout.meta.name}.zwo`, fileHandler.Type.TextPlain);
    }

    // ----------------------------------------------------------------- render
    render() {
        this.innerHTML = `
            <header class="nf-editor-head">${this.editing ? `
                <h2 class="nf-h1">Edit “${esc(this.editing.name || 'My workout')}”</h2>
                <p class="nf-muted">Save changes puts the new version in its place in your Workouts; Save as new keeps both.${this.editing.messages ? ' Its text messages are not kept when you save.' : ''} ${RANGE_NOTE}</p>` : `
                <h2 class="nf-h1">Create a workout</h2>
                <p class="nf-muted">Add intervals, then Save: it goes to your Workouts, under Yours; Edit on it there to change it, Download gives the .zwo. ${RANGE_NOTE}</p>`}
            </header>
            <div class="nf-cr">
                <div class="nf-cr-meta">
                    <label class="nf-cr-field"><span>Name</span>
                        <input name="name" type="text" class="editor--name" placeholder="My workout" autocomplete="off" value="${esc(this.meta.name)}"></label>
                    <label class="nf-cr-field"><span>Type</span>
                        <input name="category" type="text" list="nf-cr-categories" placeholder="Threshold, Endurance…" autocomplete="off" value="${esc(this.meta.category)}"></label>
                    <datalist id="nf-cr-categories">${CATEGORIES.map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
                    <label class="nf-cr-field nf-cr-wide"><span>Description <span class="nf-muted">(optional)</span></span>
                        <textarea name="description" rows="2" placeholder="What it is for, how to ride it">${esc(this.meta.description)}</textarea></label>
                </div>
                <div class="nf-cr-bar">
                    <div class="nf-cr-units" role="group" aria-label="Power in">
                        <span class="nf-muted">Power in</span>
                        <button type="button" class="nf-chip" data-action="unit" data-unit="w">Watts</button>
                        <button type="button" class="nf-chip" data-action="unit" data-unit="pct">% FTP</button>
                    </div>
                    <p class="nf-muted nf-small" data-v="unit-note"></p>
                </div>
                <div class="nf-cr-profile">
                    <svg viewBox="0 0 240 44" preserveAspectRatio="none" role="img" aria-label="Profile of the workout" data-v="profile"></svg>
                    <p class="nf-muted" data-v="total"></p>
                </div>
                <ol class="nf-cr-rows" data-v="rows" aria-label="Intervals"></ol>
                <div class="nf-cr-actions">
                    <button type="button" class="nf-btn" data-action="add">+ Add interval</button>
                    <span class="nf-cr-spacer"></span>
                    <button type="button" class="nf-btn" data-action="clear">${this.editing ? 'Stop editing' : 'Start over'}</button>
                    <button type="button" class="nf-btn" data-action="download">Download .zwo</button>${this.editing ? `
                    <button type="button" class="nf-btn" data-action="save-new">Save as new</button>
                    <button type="button" class="nf-btn nf-primary" data-action="save">Save changes</button>` : `
                    <button type="button" class="nf-btn nf-primary" data-action="save">Save to Workouts</button>`}
                </div>
                <p class="nf-cr-message" data-v="message" role="status" aria-live="polite"></p>
            </div>`;
        this.renderUnit();
        this.renderRows();
        this.renderSummary();
    }
    renderUnit() {
        const unit = this.shownUnit();
        for(const b of this.querySelectorAll('[data-action="unit"]')) {
            b.setAttribute('aria-pressed', String(b.dataset.unit === unit));
            b.disabled = b.dataset.unit === 'w' && !(this.ftp > 0);
        }
        const note = this.querySelector('[data-v="unit-note"]');
        if(note) {
            note.textContent = this.ftp > 0 ?
                `FTP ${this.ftp} W. Saved as % of FTP: the watts follow your FTP after a test.` :
                'Set your FTP in You to work in watts.';
        }
    }
    // the rows from scratch (after add, delete, move, a new unit); focus goes to a field of
    // the row `focus`, or to the same button after a move
    renderRows(focus, move) {
        const list = this.querySelector('[data-v="rows"]');
        if(!list) return;
        const unit = this.shownUnit();
        const u = unit === 'w' ? 'W' : '%';
        const n = this.rows.length;
        list.innerHTML = this.rows.map((row, i) => `
            <li class="nf-cr-row" data-row="${i}">
                <span class="nf-cr-n" aria-hidden="true">${i + 1}</span>
                <label class="nf-cr-f nf-cr-dur"><span>Duration</span>
                    <input name="duration" type="text" inputmode="decimal" autocomplete="off" placeholder="m:ss" value="${esc(formatDuration(row.duration))}" aria-label="Interval ${i + 1}, duration"></label>
                <label class="nf-cr-f nf-cr-pow"><span>Power <b>${u}</b></span>
                    <input name="power" type="text" inputmode="decimal" autocomplete="off" value="${esc(formatPower(row.power, unit, this.ftp))}" aria-label="Interval ${i + 1}, power in ${unit === 'w' ? 'watts' : '% of FTP'}">
                    <small data-hint="power"></small></label>
                <div class="nf-cr-f nf-cr-range" role="group" aria-label="Interval ${i + 1}, range of power, optional"><span>Range <b>${u}</b></span>
                    <span class="nf-cr-pair">
                        <input name="rangeLow" type="text" inputmode="decimal" autocomplete="off" placeholder="–" value="${esc(formatPower(row.rangeLow, unit, this.ftp))}" aria-label="Interval ${i + 1}, range from, optional">
                        <span aria-hidden="true">–</span>
                        <input name="rangeHigh" type="text" inputmode="decimal" autocomplete="off" placeholder="–" value="${esc(formatPower(row.rangeHigh, unit, this.ftp))}" aria-label="Interval ${i + 1}, range to, optional">
                    </span>
                    <small data-hint="range"></small></div>
                <label class="nf-cr-f nf-cr-ramp"><span>Ramp to <b>${u}</b></span>
                    <input name="ramp" type="text" inputmode="decimal" autocomplete="off" placeholder="–" value="${esc(formatPower(row.ramp, unit, this.ftp))}" aria-label="Interval ${i + 1}, ramp to, optional">
                    <small data-hint="ramp"></small></label>
                <label class="nf-cr-f nf-cr-cad"><span>Cadence</span>
                    <input name="cadence" type="text" inputmode="numeric" autocomplete="off" placeholder="–" value="${esc(row.cadence ?? '')}" aria-label="Interval ${i + 1}, cadence in rpm, optional"></label>
                <label class="nf-cr-f nf-cr-slope"><span>Slope %</span>
                    <input name="slope" type="text" inputmode="decimal" autocomplete="off" placeholder="–" value="${esc(row.slope ?? '')}" aria-label="Interval ${i + 1}, slope in %, optional, instead of power"></label>
                <div class="nf-cr-tools">
                    <button type="button" class="nf-cr-tool" data-action="up" aria-label="Move interval ${i + 1} up"${i === 0 ? ' disabled' : ''}>↑</button>
                    <button type="button" class="nf-cr-tool" data-action="down" aria-label="Move interval ${i + 1} down"${i === n - 1 ? ' disabled' : ''}>↓</button>
                    <button type="button" class="nf-cr-tool" data-action="duplicate" aria-label="Duplicate interval ${i + 1}">⧉</button>
                    <button type="button" class="nf-cr-tool" data-action="delete" aria-label="Delete interval ${i + 1}">✕</button>
                </div>
            </li>`).join('');
        list.querySelectorAll('[data-row]').forEach((li) => this.renderRowState(li, this.rows[Number(li.dataset.row)]));
        if(Number.isInteger(focus) && focus >= 0) {
            const li = list.querySelector(`[data-row="${focus}"]`);
            (move ? li?.querySelector(`[data-action="${move}"]:not([disabled])`) ?? li?.querySelector('[name="duration"]') : li?.querySelector('[name="duration"]'))?.focus();
        }
    }
    // hints and errors of one row, without touching what is being typed
    renderRowState(li, row) {
        const unit = this.shownUnit();
        const slope = Number.isFinite(row.slope);
        const bad = new Set(rowErrors(row).map(([field]) => field));
        for(const input of li.querySelectorAll('input')) {
            const empty = input.value.trim() === '';
            // a field just emptied while typing is not an error yet: Save says what is missing
            input.setAttribute('aria-invalid', String(bad.has(input.name) && !empty));
        }
        // no power typed, a range: it starts in the middle, shown as the field's placeholder
        const middle = row.power == null && hasRange(row) ? rangeMiddle(row) : null;
        li.querySelector('[name="power"]').placeholder = middle === null ? '' : formatPower(middle, unit, this.ftp);
        li.querySelector('[data-hint="power"]').textContent = slope ? 'not used: slope' :
            middle === null ? otherUnit(row.power, unit, this.ftp) : `middle · ${otherUnit(middle, unit, this.ftp) || 'of the range'}`;
        li.querySelector('[data-hint="range"]').textContent = slope ? (row.rangeLow != null || row.rangeHigh != null ? 'not used: slope' : '') :
            hasRange(row) ? otherRange(row.rangeLow, row.rangeHigh, unit, this.ftp) : '';
        li.querySelector('[data-hint="ramp"]').textContent = slope ? '' : otherUnit(row.ramp, unit, this.ftp);
        li.classList.toggle('nf-cr-sloped', slope);
    }
    renderSummary() {
        const valid = this.rows.filter((row) => !rowErrors(row).length);
        const workout = buildWorkout({ ...this.meta, rows: valid });
        const svg = this.querySelector('[data-v="profile"]');
        // without an FTP the shares still draw the shape (and its zone colours) against 250 W
        if(svg) svg.innerHTML = valid.length ? profilePaths(workout, this.ftp || 250) : '';
        const total = this.querySelector('[data-v="total"]');
        if(total) {
            const count = this.rows.length;
            total.textContent = count ? `${formatDuration(workout.meta.duration) || '0:00'} · ${count} interval${count === 1 ? '' : 's'}` : 'No intervals yet';
        }
        const message = this.querySelector('[data-v="message"]');
        if(message?.classList.contains('nf-cr-error') && !this.rows.some((row) => rowErrors(row).length)) {
            message.textContent = '';
            message.className = 'nf-cr-message';
        }
    }
}

customElements.define('workout-editor', WorkoutEditor);

export {
    WorkoutEditor, parseDuration, formatDuration, parsePower, formatPower, otherUnit, otherRange,
    parseNumber, hasRange, startPower, rowToInterval, rowErrors, buildWorkout, toZwo,
    isEditable, intervalToRow, workoutToEditable,
};
