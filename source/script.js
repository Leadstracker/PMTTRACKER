/* ============================================================================
   BIOTEK | Product Asset Communication & Timeline Management Dashboard
   ----------------------------------------------------------------------------
   Vanilla JavaScript, no libraries. Data is kept in the browser's localStorage.

   Contents
     1. Configuration     stages, teams, lists, default settings
     2. Dates             working-day arithmetic
     3. Store             load / save / import / export
     4. Workflow engine   the rules: status, delays, moving between stages
     5. Sample data       built by running assets through the workflow engine
     6. View helpers      escaping, icons, status labels, small components
     7. Views             one function per page
     8. Dialogs           add, edit, update, complete, return, comment, delete
     9. Events & router
   ========================================================================= */
'use strict';

/* 1 ========================================================= Configuration */

const STORAGE_KEY = 'biotek-asset-dashboard';
const DATA_VERSION = 1;

const TEAMS = ['Field PM', 'PM Team', 'HO PMT', 'Design Team'];

/* type 'review' = the stage is a wait for someone's feedback or approval, so it
   shows amber while it is open. type 'work' = someone is producing, shows blue.
   days, team, owner and type are only defaults; administrators change them in
   Settings. */
const STAGES = [
  { name: 'Draft Generation',    team: 'Field PM',    owner: 'Rohan Mehta',   days: 5, type: 'work',   next: 'Prepare the initial content draft and share it with the PM Team' },
  { name: 'PM Team Review',      team: 'PM Team',     owner: 'Ananya Shah',   days: 3, type: 'review', next: 'Review the draft and send feedback to Field PM' },
  { name: 'Draft Revision',      team: 'Field PM',    owner: 'Rohan Mehta',   days: 3, type: 'work',   next: 'Make the requested changes and share the draft with HO PMT' },
  { name: 'HO PMT Review',       team: 'HO PMT',      owner: 'Vikram Desai',  days: 4, type: 'review', next: 'Review the draft and suggest modifications' },
  { name: 'Field PM Validation', team: 'Field PM',    owner: 'Kavya Nair',    days: 2, type: 'work',   next: 'Apply the HO PMT changes and validate the content' },
  { name: 'Design Submission',   team: 'Design Team', owner: 'Arjun Patel',   days: 5, type: 'work',   next: 'Design the asset from the final draft and share it for review' },
  { name: 'Final Design Review', team: 'HO PMT',      owner: 'Neha Kulkarni', days: 3, type: 'review', next: 'Collect final approval in the Product Marketing WhatsApp Group' },
  { name: 'Publication',         team: 'HO PMT',      owner: 'Neha Kulkarni', days: 1, type: 'work',   next: 'Release the approved asset' }
];
const LAST = STAGES.length - 1;       // index of Publication
const FINAL_REVIEW = 6;               // index of Final Design Review
const DESIGN = 5;                     // index of Design Submission
const PUBLISHED = STAGES.length;      // asset.current when every stage is done

const ASSET_TYPES = ['Visual Aid', 'Product Monograph', 'Brochure', 'Clinical Summary', 'Emailer', 'Product Bulletin', 'Training Module', 'Surgical Technique Guide', 'Other'];
const AREAS = ['Knee', 'Shoulder', 'Hip', 'Elbow', 'Foot & Ankle', 'Extremities', 'Osteotomy'];
const DELAY_REASONS = ['Awaiting clinical inputs', 'Reviewer unavailable', 'Multiple revision rounds', 'Claims or regulatory check pending', 'Design capacity', 'Product data incomplete', 'Priority changed', 'Other'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function defaultSettings() {
  const y = Number(today().slice(0, 4));
  const holidays = [y - 1, y, y + 1].flatMap(n => [`${n}-01-26`, `${n}-08-15`, `${n}-10-02`]);
  return {
    stages: STAGES.map(({ days, team, owner, type }) => ({ days, team, owner, type })),
    workingDays: [1, 2, 3, 4, 5],     // 0 = Sunday
    holidays,
    lateMode: 'shift',                // 'shift' = re-plan later stages, 'hold' = keep dates
    user: { name: 'Product Marketing', role: 'Administrator' }
  };
}

/* 2 ================================================================= Dates
   Every date is an ISO text 'YYYY-MM-DD', so dates compare with < and >.
   Arithmetic runs in UTC so that daylight saving can never move a day.      */

const toDate = iso => new Date(iso + 'T00:00:00Z');
const toISO = date => date.toISOString().slice(0, 10);
const addDays = (iso, n) => { const d = toDate(iso); d.setUTCDate(d.getUTCDate() + n); return toISO(d); };
const dayGap = (a, b) => Math.round((toDate(b) - toDate(a)) / 864e5);
const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(toDate(v)) && toISO(toDate(v)) === v;

function today() {
  const d = new Date();
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
}
function isWorkingDay(iso) {
  return state.settings.workingDays.includes(toDate(iso).getUTCDay()) && !state.settings.holidays.includes(iso);
}
/** Move n working days forward (n > 0) or back (n < 0). */
function addWorkingDays(iso, n) {
  const step = n < 0 ? -1 : 1;
  let left = Math.abs(n), guard = 0;
  while (left > 0 && guard++ < 5000) { iso = addDays(iso, step); if (isWorkingDay(iso)) left--; }
  return iso;
}
/** Working days after `from`, up to and including `to`. */
function workingDaysBetween(from, to) {
  let n = 0;
  for (let d = addDays(from, 1), guard = 0; d <= to && guard < 5000; d = addDays(d, 1), guard++) if (isWorkingDay(d)) n++;
  return n;
}
/** Working days past the deadline. A missed deadline always counts at least 1. */
const daysOver = (deadline, ref) => ref > deadline ? Math.max(1, workingDaysBetween(deadline, ref)) : 0;
const laterOf = (a, b) => a > b ? a : b;

const fmt = (iso, opts) => iso ? toDate(iso).toLocaleDateString('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short', ...opts }) : '–';
const fmtFull = iso => fmt(iso, { year: 'numeric' });
const fmtStamp = ts => new Date(ts).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

/* 3 ================================================================= Store */

let state = { settings: null };       // { version, settings, assets, nextNo, deleted }
let storageOK = true;

function save() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); storageOK = true; }
  catch (err) { storageOK = false; toast('This browser is not saving data. Export a backup before you close the page.'); }
}
function load() {
  let raw = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
    const data = JSON.parse(raw);
    if (validData(data)) { state = data; return; }
  } catch (err) { /* missing, blocked or damaged: fall through to sample data */ }
  // Never throw away unreadable records: keep a copy before loading the samples
  if (raw) try { localStorage.setItem(STORAGE_KEY + '-recovery', raw); } catch (err) { /* storage full */ }
  resetToSample();
}
/** Structure check used for stored data and for imported backups. */
function validData(d) {
  const optDate = v => v === null || isDate(v);
  return !!d && d.version === DATA_VERSION && Array.isArray(d.assets) && Array.isArray(d.deleted) && Number.isInteger(d.nextNo)
    && !!d.settings && Array.isArray(d.settings.stages) && d.settings.stages.length === STAGES.length
    && d.settings.stages.every(s => Number.isInteger(s.days) && s.days > 0 && TEAMS.includes(s.team) && typeof s.owner === 'string')
    && Array.isArray(d.settings.workingDays) && d.settings.workingDays.length > 0 && d.settings.workingDays.every(n => Number.isInteger(n) && n >= 0 && n <= 6)
    && Array.isArray(d.settings.holidays) && d.settings.holidays.every(isDate) && !!d.settings.user && typeof d.settings.user.name === 'string'
    && d.assets.every(a => a && typeof a.id === 'string' && typeof a.product === 'string' && isDate(a.initiated) && isDate(a.committed) && optDate(a.completed)
      && Number.isInteger(a.current) && a.current >= 0 && a.current <= PUBLISHED
      && Array.isArray(a.feedback) && Array.isArray(a.log)
      && Array.isArray(a.stages) && a.stages.length === STAGES.length
      && a.stages.every((s, i) => isDate(s.planned) && optDate(s.start) && optDate(s.actual) && Array.isArray(s.runs) && TEAMS.includes(s.team)
        && Number.isInteger(s.days) && s.days > 0 && (i > a.current || s.start) && (i >= a.current || s.actual)));
}
const getAsset = id => state.assets.find(a => a.id === id);
const isAdmin = () => state.settings.user.role === 'Administrator';

/* 4 ======================================================= Workflow engine
   Pure rules. Nothing here touches the page.

   Asset  { id, product, type, area, initiatingTeam, assignedPerson, initiated,
            committed, completed, current, stages[8], approval, feedback[], log[] }
   Stage  { days, team, owner, type, planned, start, actual, awaiting,
            nextAction, delayReason, followUp, runs[] }

   committed  the publication date promised at the start. It never moves by
              itself, so on-time completion is measured against it.
   planned    the working deadline of one stage. When an earlier stage runs late
              it can move out, so the next team still gets its full time and is
              not blamed for someone else's delay.
   runs       earlier passes through a stage that was sent back for changes.   */

function nowStamp(date) {             // real time for today, office hours for back-dated sample data
  return !date || date === today() ? new Date().toISOString() : date + 'T06:30:00.000Z';
}
function addLog(asset, text, { by, date } = {}) {
  asset.log.push({ ts: nowStamp(date), by: by || state.settings.user.name, text });
}
function addFeedback(asset, { kind, text, stage, by, date }) {   // append only: nothing edits or removes an entry
  asset.feedback.push({ ts: nowStamp(date), by: by || state.settings.user.name, kind, stage, text });
}

/** Default plan: each stage starts when the previous one is due. */
function buildPlan(start, stageDefs) {
  let cursor = start;
  return stageDefs.map(d => (cursor = addWorkingDays(cursor, d.days)));
}

function createAsset(info, stageDefs, opts = {}) {
  const no = state.nextNo++;
  const asset = {
    id: `BTK-${info.initiated.slice(0, 4)}-${String(no).padStart(3, '0')}`,
    ...info, completed: null, current: 0, approval: null, feedback: [], log: [],
    stages: stageDefs.map((d, i) => ({
      days: d.days, team: d.team, owner: d.owner, type: d.type, planned: d.planned,
      start: i === 0 ? info.initiated : null, actual: null,
      awaiting: null, nextAction: '', delayReason: '', followUp: '', runs: []
    }))
  };
  asset.committed = asset.stages[LAST].planned;
  state.assets.push(asset);
  addLog(asset, `Asset created. Stage 1 ${STAGES[0].name} assigned to ${asset.stages[0].team}, due ${fmtFull(asset.stages[0].planned)}`, opts);
  return asset;
}

const isPublished = a => a.current >= PUBLISHED;
const currentStage = a => a.stages[Math.min(a.current, LAST)];
const isAwaiting = s => s.awaiting === null ? s.type === 'review' : s.awaiting;
const nextActionOf = a => isPublished(a) ? 'None, asset is published' : (currentStage(a).nextAction || STAGES[a.current].next);

/** Status of one stage: done | late | overdue | awaiting | progress | pending */
function stageStatus(asset, i, ref = today()) {
  const s = asset.stages[i];
  if (i < asset.current) return s.actual > s.planned ? 'late' : 'done';
  if (i > asset.current || s.start > ref) return 'pending';
  if (ref > s.planned) return 'overdue';          // only when the stage deadline has passed
  return isAwaiting(s) ? 'awaiting' : 'progress';
}
/** Status of the whole asset = status of its current stage, or 'published'. */
const assetStatus = a => isPublished(a) ? 'published' : stageStatus(a, a.current);
const isOverdue = a => assetStatus(a) === 'overdue';
const inReview = a => !isPublished(a) && assetStatus(a) !== 'pending' && isAwaiting(currentStage(a));
const publishedOnTime = a => a.completed <= a.committed;

/** Working days used by a stage in its current pass. */
function stageElapsed(asset, i) {
  const s = asset.stages[i];
  return !s.start || s.start > today() ? 0 : workingDaysBetween(s.start, s.actual || today());
}
/** Working days late, including earlier passes that were sent back. */
function stageDelay(asset, i) {
  const s = asset.stages[i];
  const earlier = s.runs.reduce((n, r) => n + daysOver(r.planned, r.end), 0);
  return earlier + (s.start ? daysOver(s.planned, s.actual || today()) : 0);
}
/** Days against the current deadline: positive = remaining, negative = overdue. */
function daysToDeadline(a) {
  if (isPublished(a)) return null;
  const s = currentStage(a), t = today();
  return t > s.planned ? -daysOver(s.planned, t) : workingDaysBetween(t, s.planned);
}
const turnaround = a => a.initiated > today() ? 0 : workingDaysBetween(a.initiated, a.completed || today());
const completion = a => Math.round(a.current / STAGES.length * 100);

/** Earliest realistic publication date if every remaining stage takes its standard time. */
function forecast(a) {
  if (isPublished(a)) return a.completed;
  let cursor = laterOf(currentStage(a).planned, today());
  for (let i = a.current + 1; i <= LAST; i++) cursor = laterOf(a.stages[i].planned, addWorkingDays(cursor, a.stages[i].days));
  return cursor;
}
const slippage = a => daysOver(a.committed, forecast(a));

/** Push later deadlines out so each stage keeps its standard days. Never pulls a date in. */
function replanFrom(asset, i, cursor) {
  let moved = false;
  for (; i <= LAST; i++) {
    const s = asset.stages[i], needed = addWorkingDays(cursor, s.days);
    if (needed > s.planned) { s.planned = needed; moved = true; }
    cursor = s.planned;
  }
  return moved;
}

/** Finish the current stage and open the next one. The only way forward. */
function completeStage(asset, { date, delayReason = '', approver = '', nextOwner = '' }, opts = {}) {
  const i = asset.current, s = asset.stages[i];
  if (isPublished(asset)) throw new Error('This asset is already published.');
  if (!isDate(date) || date < s.start) throw new Error(`The completion date cannot be before the stage started (${fmtFull(s.start)}).`);
  if (date > today()) throw new Error('The completion date cannot be in the future.');
  if (date > s.planned && !(delayReason || s.delayReason)) throw new Error('This stage is late. Select a delay reason.');
  if (i === FINAL_REVIEW && !approver) throw new Error('Publication needs final design approval. Confirm the approval and name the approver.');
  if (i === LAST && !asset.approval) throw new Error('This asset has no final design approval, so it cannot be published.');

  if (delayReason) s.delayReason = delayReason;
  s.actual = date;
  if (i === FINAL_REVIEW) asset.approval = { by: approver, date };
  asset.current++;
  const late = daysOver(s.planned, date);
  addLog(asset, `Stage ${i + 1} ${STAGES[i].name} completed ${late ? `${plural(late, 'working day')} late. Reason: ${s.delayReason}` : 'within timeline'}${i === FINAL_REVIEW ? `. Final design approved by ${approver}` : ''}`, opts);

  if (i === LAST) {
    asset.completed = date;
    addLog(asset, `Asset published in ${plural(turnaround(asset), 'working day')}, ${publishedOnTime(asset) ? 'on or before' : 'after'} the planned date of ${fmtFull(asset.committed)}`, opts);
    return;
  }
  const next = asset.stages[i + 1];
  next.start = date;
  if (nextOwner) next.owner = nextOwner;
  const moved = state.settings.lateMode === 'shift' && replanFrom(asset, i + 1, date);
  addLog(asset, `Stage ${i + 2} ${STAGES[i + 1].name} started. Responsible: ${next.team} (${next.owner}), due ${fmtFull(next.planned)}${moved ? '. Later deadlines moved because of the delay' : ''}`, opts);
}

/** Send an asset back to an earlier stage. Old dates are archived in runs[]. */
function returnToStage(asset, to, reason, opts = {}) {
  const from = asset.current, date = opts.date || today();
  if (!(to >= 0 && to < from)) throw new Error('Choose a stage that comes before the current one.');
  if (!reason) throw new Error('Describe the changes needed.');
  for (let i = to; i <= Math.min(from, LAST); i++) {
    const s = asset.stages[i];
    if (s.start) s.runs.push({ start: s.start, planned: s.planned, end: s.actual || laterOf(date, s.start), returned: !s.actual, owner: s.owner, team: s.team, delayReason: s.delayReason });
    Object.assign(s, { start: null, actual: null, awaiting: null, delayReason: '', followUp: '', nextAction: '' });
  }
  const s = asset.stages[to];
  s.start = date;
  s.planned = addWorkingDays(date, s.days);
  replanFrom(asset, to + 1, s.planned);
  asset.current = to;
  asset.completed = null;
  if (to <= FINAL_REVIEW) asset.approval = null;
  addFeedback(asset, { kind: 'Revision request', stage: Math.min(from, LAST), text: reason, ...opts });
  addLog(asset, `Returned from ${from > LAST ? 'Published' : `stage ${from + 1} ${STAGES[from].name}`} to stage ${to + 1} ${STAGES[to].name}. Responsible: ${s.team} (${s.owner}), due ${fmtFull(s.planned)}`, opts);
}

/** Change fields on a stage and log each change with its old and new value. */
function updateStage(asset, i, patch, reason = '', opts = {}) {
  const s = asset.stages[i];
  const labels = { team: 'responsible team', owner: 'owner', planned: 'planned date', awaiting: 'waiting state', nextAction: 'next action', delayReason: 'delay reason', followUp: 'follow-up date' };
  const show = (k, v) => k === 'awaiting' ? ((v === null ? s.type === 'review' : v) ? 'awaiting feedback' : 'in progress') : !v ? 'none' : (k === 'planned' || k === 'followUp') ? fmtFull(v) : v;
  let n = 0;
  for (const [k, v] of Object.entries(patch)) {
    if (s[k] === v || show(k, s[k]) === show(k, v)) continue;
    addLog(asset, `Stage ${i + 1} ${STAGES[i].name}: ${labels[k]} changed from ${show(k, s[k])} to ${show(k, v)}${k === 'planned' && reason ? `. Reason: ${reason}` : ''}`, opts);
    s[k] = v; n++;
  }
  return n;
}

/* 5 =========================================================== Sample data
   Real Biotek product names, invented schedules, people and comments. Dates are
   relative to today, so the demo always shows a live mix of statuses.
   Row: product, type, area, lead, working days since start, days taken per
   completed stage, extras.                                                   */

const SAMPLE = [
  ['BUTTONFIX Fixation Button', 'Visual Aid', 'Knee', 'Rohan Mehta', 145, [5, 3, 3, 4, 2, 5, 3, 1]],
  ['VIMFIX-LR Knotless Anchor', 'Brochure', 'Shoulder', 'Kavya Nair', 133, [5, 4, 3, 7, 2, 6, 3, 1]],
  ['FIBERKNOT All-Suture Anchor', 'Product Monograph', 'Shoulder', 'Rohan Mehta', 118, [5, 3, 3, 4, 2, 4, 3, 1]],
  ['AC-FIX Fixation Button', 'Emailer', 'Shoulder', 'Kavya Nair', 104, [4, 2, 3, 4, 2, 5, 3, 1]],
  ['MINI-VIM PK Ligament Anchor', 'Product Bulletin', 'Hip', 'Rohan Mehta', 90, [6, 3, 4, 8, 2, 7, 4, 1]],
  ['SOFTFIX-PK Interference Screw', 'Clinical Summary', 'Knee', 'Ananya Shah', 82, [5, 3, 3, 4, 2, 5, 3, 1]],
  ['BIOCINCH Meniscus Repair', 'Training Module', 'Knee', 'Kavya Nair', 70, [5, 3, 3, 3, 2, 5, 2, 1]],
  ['ONBUTTON CL Closed Loop', 'Visual Aid', 'Knee', 'Rohan Mehta', 57, [5, 3, 3, 4, 2, 5, 3, 1]],
  ['BIO-VIM Bioabsorbable Anchor', 'Brochure', 'Shoulder', 'Ananya Shah', 54, [5, 3, 5, 6, 2, 8, 3, 1]],
  ['TIBIAL POST Fixation Screw', 'Product Bulletin', 'Knee', 'Kavya Nair', 36, [5, 3, 3, 4, 2, 5, 3, 1]],
  ['BioFiber Tape', 'Emailer', 'Extremities', 'Rohan Mehta', 28, [4, 3, 3, 3, 2, 5, 3, 1]],

  ['SHUTTLE FERRY Suture Passer', 'Brochure', 'Knee', 'Kavya Nair', 3, []],
  ['ONLOC Drill Guide System', 'Surgical Technique Guide', 'Knee', 'Rohan Mehta', 8, []],
  ['BUTTONFIX-W Fixation Buttons', 'Visual Aid', 'Extremities', 'Kavya Nair', 7, [5]],
  ['MR-FIX PEEK Fixation Button', 'Product Monograph', 'Knee', 'Rohan Mehta', 15, [5, 4], { reason: 'Product data incomplete', follow: 1 }],
  ['VIMFIX-BT Ligament Anchor', 'Clinical Summary', 'Shoulder', 'Ananya Shah', 22, [5, 3, 4], { reason: 'Reviewer unavailable', follow: -1 }],
  ['FIBERKNOT Knotless 2.9 mm', 'Visual Aid', 'Shoulder', 'Kavya Nair', 14, [5, 3, 3]],
  ['SMART-FIX PEEK Tibial Base Plate', 'Brochure', 'Knee', 'Rohan Mehta', 21, [6, 4, 3]],
  ['MINI-VIM Titanium Anchor', 'Training Module', 'Foot & Ankle', 'Ananya Shah', 17, [5, 3, 3, 5]],
  ['VIMFIX-PK Ligament Anchor', 'Visual Aid', 'Shoulder', 'Rohan Mehta', 32, [5, 3, 4, 5, 2], { reason: 'Design capacity', follow: 2 }],
  ['SURESHOT Transtibial Femoral Aimer', 'Product Bulletin', 'Knee', 'Kavya Nair', 26, [5, 3, 3, 4, 2, 5], { returnAfter: 2 }],
  ['BIO-VIM LRP Knotless Anchor', 'Product Monograph', 'Shoulder', 'Ananya Shah', 28, [5, 3, 3, 4, 2, 6], { follow: 1 }],
  ['AI Reamer', 'Surgical Technique Guide', 'Knee', 'Rohan Mehta', 25, [5, 3, 3, 4, 2, 6]],
  ['BIOTRAC LD', 'Emailer', 'Hip', 'Kavya Nair', 24, [5, 3, 3, 4, 2, 3, 3]]
];
const SAMPLE_REVIEWS = {
  1: ['Shorten the opening section and lead with the product features.', 'Structure is good. Add the size and reference table on page 2.', 'Move the ordering information to the last page.'],
  3: ['Use the approved product name with the registered mark throughout.', 'Attach the source document for each performance statement.', 'Align the headline with the current campaign line.'],
  6: ['Increase the clear space around the logo and correct the blue.', 'Approved after the contact details were corrected.', 'Layout approved. Use the high-resolution product image.']
};
const LATE_SAMPLE_REASON = { 'Field PM': 'Product data incomplete', 'PM Team': 'Reviewer unavailable', 'HO PMT': 'Multiple revision rounds', 'Design Team': 'Design capacity' };

function resetToSample(keepSettings) {
  state = { version: DATA_VERSION, settings: keepSettings || defaultSettings(), assets: [], nextNo: 1, deleted: [] };
  const lateMode = state.settings.lateMode;
  state.settings.lateMode = 'shift';
  SAMPLE.forEach(([product, type, area, lead, ago, taken, extra = {}], n) => {
    const initiated = addWorkingDays(today(), -ago);
    const planned = buildPlan(initiated, state.settings.stages);
    const defs = state.settings.stages.map((d, i) => ({ ...d, planned: planned[i] }));
    const asset = createAsset({ product, type, area, initiatingTeam: 'Field PM', assignedPerson: lead, initiated }, defs, { by: lead, date: initiated });
    let day = initiated;
    taken.forEach((d, i) => {
      const s = currentStage(asset);
      day = addWorkingDays(day, d);
      if (SAMPLE_REVIEWS[i]) addFeedback(asset, { kind: 'Feedback', stage: i, text: SAMPLE_REVIEWS[i][n % 3], by: s.owner, date: day });
      completeStage(asset, { date: day, delayReason: day > s.planned ? LATE_SAMPLE_REASON[s.team] : '', approver: i === FINAL_REVIEW ? s.owner : '' }, { by: s.owner, date: day });
    });
    if (extra.returnAfter) {
      day = addWorkingDays(day, extra.returnAfter);
      returnToStage(asset, DESIGN, 'Product image is from the earlier version. Replace it and resize the feature table.', { by: currentStage(asset).owner, date: day });
    }
    const s = currentStage(asset);
    if (extra.reason) s.delayReason = extra.reason;
    if (extra.follow) s.followUp = addWorkingDays(today(), extra.follow);
  });
  state.settings.lateMode = lateMode;
  save();
}

/* 6 ========================================================== View helpers */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
/** Escape every value that came from a person before it goes into HTML. */
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const average = list => list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0;
const round1 = n => Math.round(n * 10) / 10;
const unique = list => [...new Set(list.filter(Boolean))].sort((a, b) => a.localeCompare(b));
const options = (list, selected) => list.map(o => { const [v, l] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(v)}"${String(v) === String(selected ?? '') ? ' selected' : ''}>${esc(l)}</option>`; }).join('');
const people = () => unique([...state.settings.stages.map(s => s.owner), ...state.assets.flatMap(a => [a.assignedPerson, ...a.stages.map(s => s.owner)])]);

const ICONS = {
  check: 'M5 12.5l4.5 4.5L19 7', clock: 'M12 7v5.5l4 2M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17', alert: 'M12 6v8M12 18v.1',
  play: 'M8 5l10 7-10 7z', dash: 'M6 12h12', edit: 'M4 20l1-4L16 5l3 3L8 19zM14 7l3 3', trash: 'M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13M10 11v5M14 11v5',
  update: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4', plus: 'M12 5v14M5 12h14', download: 'M12 4v11M7.5 11l4.5 4.5 4.5-4.5M5 20h14'
};
const icon = name => `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[name]}"/></svg>`;

const STATUS = {
  published: ['Published', 'check'], done: ['Completed on time', 'check'], late: ['Completed late', 'check'],
  progress: ['In progress', 'play'], awaiting: ['Awaiting review', 'clock'], overdue: ['Overdue', 'alert'], pending: ['Not started', 'dash']
};
const badge = (st, label) => `<span class="status s-${st}">${icon(STATUS[st][1])}${esc(label || STATUS[st][0])}</span>`;
const legend = () => `<div class="legend" aria-label="Status colours">${['done', 'progress', 'awaiting', 'overdue', 'late', 'pending'].map(s => badge(s)).join('')}</div>`;
const strip = a => `<span class="strip" role="img" aria-label="${completion(a)}% complete">${a.stages.map((s, i) => `<i class="s-${stageStatus(a, i)}"></i>`).join('')}</span>`;
const assetLink = a => `<a class="link nowrap" href="#/asset/${encodeURIComponent(a.id)}">${esc(a.id)}</a>`;
const stageLabel = a => isPublished(a) ? 'Published' : `${a.current + 1}. ${STAGES[a.current].name}`;

function daysLabel(a) {
  if (isPublished(a)) { const d = daysOver(a.committed, a.completed); return d ? `<span class="red">${d} d late</span>` : '<span class="green">On time</span>'; }
  const n = daysToDeadline(a);
  return n < 0 ? `<span class="red">${plural(-n, 'day')} delayed</span>` : n === 0 ? '<b>Due today</b>' : `${plural(n, 'day')} left`;
}
const pageHead = (title, text, buttons = '') => `<div class="page-head"><div><h1>${title}</h1>${text ? `<p>${text}</p>` : ''}</div><div class="actions">${buttons}</div></div>`;
const addButton = () => `<button class="btn primary" data-act="add">${icon('plus')}Add new asset</button>`;
const emptyState = (title, text) => `<div class="empty"><b>${title}</b>${text}</div>`;

let toastTimer;
function toast(text) {
  $('#toast').innerHTML = `<div>${esc(text)}</div>`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('#toast').innerHTML = ''; }, 4200);
}

/* 7 ================================================================= Views */

/* ---- 7.1 Dashboard ---- */
function viewDashboard() {
  const all = state.assets, open = all.filter(a => !isPublished(a)), done = all.filter(isPublished);
  if (!all.length) return pageHead('Dashboard', '', addButton()) + `<div class="panel">${emptyState('No assets yet', 'Add the first asset to start tracking its timeline.')}</div>`;

  const overdue = open.filter(isOverdue), review = open.filter(inReview), onTime = done.filter(publishedOnTime);
  const slipping = open.filter(a => slippage(a) > 0);
  const byTeam = TEAMS.map(team => {
    const list = overdue.filter(a => currentStage(a).team === team);
    return { team, n: list.length, days: list.reduce((t, a) => t - daysToDeadline(a), 0) };
  }).sort((a, b) => b.n - a.n || b.days - a.days);
  const top = byTeam[0];

  const headline = overdue.length
    ? `${overdue.length} of ${plural(open.length, 'open asset')} ${overdue.length === 1 ? 'is' : 'are'} past the stage deadline. ${top.team} holds ${top.n === overdue.length ? (top.n === 1 ? 'it' : 'all of them') : top.n}.`
    : `Every open asset is within its stage deadline.`;
  const sub = open.length ? (slipping.length ? `At standard pace, ${plural(slipping.length, 'asset')} will miss the planned publication date.` : 'All open assets are on course for their planned publication date.') : 'No assets are open right now.';

  const kpi = (label, value, note, filter, alert) => `<button class="kpi${alert ? ' alert' : ''}" data-act="kpi" data-status="${filter}"><span>${label}</span><b>${value}</b><small>${note}</small></button>`;

  return pageHead('Dashboard', '', addButton()) + `
    <div class="bracket headline"><strong>${headline}</strong><span>${sub}</span></div>
    <section class="kpis" aria-label="Key figures">
      ${kpi('Total assets', all.length, 'All records', '')}
      ${kpi('Assets in progress', open.length, 'Not yet published', 'open')}
      ${kpi('Published assets', done.length, `${onTime.length} on time`, 'published')}
      ${kpi('Pending for review', review.length, `${review.filter(isOverdue).length} of them overdue`, 'review')}
      ${kpi('Overdue assets', overdue.length, 'Past stage deadline', 'overdue', overdue.length > 0)}
      ${kpi('On-time completion', done.length ? Math.round(onTime.length / done.length * 100) + '%' : '–', 'Of published assets', 'published')}
    </section>
    <section class="panel"><h2>Assets by current stage</h2>${chartPipeline(open)}</section>
    <div class="grid">
      <div class="c5 pair">
        <section class="panel"><h2>Asset status</h2>${chartStatus(all)}</section>
        <section class="panel"><h2>Delayed assets by team</h2>${chartDelays(byTeam, overdue.length)}</section>
      </div>
      <section class="panel c7"><h2>Average time per stage</h2>${chartStageTime(all, done)}</section>
      <section class="panel c7"><h2>Upcoming deadlines</h2>${listDeadlines(open)}</section>
      <section class="panel c5 fill"><h2>Monthly publications</h2>${chartMonthly(done)}</section>
    </div>`;
}

function chartPipeline(open) {
  return `<div class="pipeline">${STAGES.map((st, i) => {
    const here = open.filter(a => a.current === i), late = here.filter(isOverdue).length;
    return `<button class="pipe${late ? ' hot' : here.length ? ' has' : ''}" data-act="stage-filter" data-stage="${i}"><span>${i + 1}. ${st.name}</span><b>${here.length}</b><small>${late ? `<span class="red">${late} overdue</span>` : here.length ? 'On schedule' : 'Empty'}</small></button>`;
  }).join('')}</div>`;
}

function chartStatus(all) {
  const rows = [['published', 'Published'], ['progress', 'In progress, on schedule'], ['awaiting', 'Awaiting review, on schedule'], ['overdue', 'Overdue'], ['pending', 'Not started']]
    .map(([st, label]) => ({ st, label, n: all.filter(a => assetStatus(a) === st).length })).filter(r => r.n);
  return `<div class="split" aria-hidden="true">${rows.map(r => `<button tabindex="-1" class="s-${r.st}" style="flex:${r.n}" data-act="kpi" data-status="${r.st}" data-tip="${r.label}\n${plural(r.n, 'asset')}"></button>`).join('')}</div>
    <ul class="split-list">${rows.map(r => `<li><button data-act="kpi" data-status="${r.st}">${badge(r.st, r.label)}<b class="num">${r.n}</b><em>${Math.round(r.n / all.length * 100)}%</em></button></li>`).join('')}</ul>`;
}

function chartStageTime(all, done) {
  const rows = STAGES.map((st, i) => {
    const taken = all.filter(a => a.current > i).map(a => stageElapsed(a, i) + a.stages[i].runs.reduce((n, r) => n + workingDaysBetween(r.start, r.end), 0));
    return { name: st.name, n: taken.length, avg: average(taken), std: state.settings.stages[i].days };
  });
  const max = Math.max(1, ...rows.map(r => Math.max(r.avg, r.std))) * 1.05;
  const std = state.settings.stages.reduce((n, s) => n + s.days, 0);
  return `<p class="figure"><b>${done.length ? round1(average(done.map(turnaround))) : '–'}</b><span>working days average turnaround, against a standard of ${std}</span></p>
    <ul class="bars">${rows.map(r => {
      const diff = round1(r.avg - r.std);
      return `<li data-tip="${r.name}\nAverage ${round1(r.avg)} working days across ${plural(r.n, 'completed stage')}\nStandard ${r.std}"><span class="name">${r.name}</span>
        <span class="bar${diff > 0 ? ' over' : ''}"><i style="width:${r.avg / max * 100}%"></i><u style="left:${r.std / max * 100}%"></u></span>
        <span class="val">${r.n ? `${round1(r.avg)} d <small>${diff > 0 ? '+' + diff + ' vs standard' : 'Within standard'}</small>` : '<small>No data yet</small>'}</span></li>`;
    }).join('')}</ul>
    <div class="key"><span><i></i>Within standard</span><span><i style="background:var(--overdue)"></i>Above standard</span><span><i class="std"></i>Standard days</span></div>`;
}

function chartDelays(byTeam, total) {
  if (!total) return emptyState('No delayed assets', 'Every team is within its stage deadline.');
  const max = Math.max(...byTeam.map(t => t.n));
  return `<ul class="bars">${byTeam.map(t => `<li data-tip="${t.team}\n${plural(t.n, 'overdue asset')}\n${plural(t.days, 'working day')} overdue in total"><button class="link name" data-act="team-overdue" data-team="${t.team}">${t.team}</button>
    <span class="bar over"><i style="width:${t.n / max * 100}%"></i></span><span class="val">${plural(t.n, 'asset')}<small>${plural(t.days, 'day')} overdue</small></span></li>`).join('')}</ul>`;
}

function chartMonthly(done) {
  const now = today(), months = [];
  let y = Number(now.slice(0, 4)), m = Number(now.slice(5, 7));
  for (let i = 0; i < 6; i++) { months.unshift(`${y}-${String(m).padStart(2, '0')}`); if (--m === 0) { m = 12; y--; } }
  const rows = months.map(k => { const l = done.filter(a => a.completed.startsWith(k)); return { label: fmt(k + '-01', { day: undefined, year: 'numeric' }), n: l.length, ok: l.filter(publishedOnTime).length }; });
  const max = Math.max(1, ...rows.map(r => r.n));
  return `<div class="cols" role="img" aria-label="${rows.map(r => `${r.label}: ${r.n}`).join(', ')}">${rows.map(r => `<div class="col" data-tip="${r.label}\n${r.n} published, ${r.ok} on time"><b>${r.n}</b><i style="height:${r.n / max * 82}%"></i></div>`).join('')}</div>
    <div class="col-labels" aria-hidden="true">${rows.map(r => `<span>${r.label}</span>`).join('')}</div>`;
}

function listDeadlines(open) {
  const list = open.filter(a => daysToDeadline(a) >= 0).sort((a, b) => currentStage(a).planned.localeCompare(currentStage(b).planned)).slice(0, 7);
  if (!list.length) return emptyState('No upcoming deadlines', 'Open assets are either overdue or already published.');
  return `<ul class="deadlines">${list.map(a => `<li><time datetime="${currentStage(a).planned}">${fmt(currentStage(a).planned)}</time><div><a class="link" href="#/asset/${esc(a.id)}">${esc(a.product)}</a><br><span class="muted small">${STAGES[a.current].name}, ${esc(currentStage(a).team)} (${esc(currentStage(a).owner)})</span></div><span class="small nowrap">${daysLabel(a)}</span></li>`).join('')}</ul>`;
}

/* ---- 7.2 Asset tracker ---- */
const NO_FILTERS = { q: '', product: '', type: '', stage: '', team: '', status: '', due: '', from: '', to: '' };
let filters = { ...NO_FILTERS };
let sort = { key: 'due', dir: 1 };

/* One definition drives the header, the sorting and the cells. */
const COLUMNS = [
  { key: 'id', label: 'Asset ID', sort: a => a.id, cell: a => `${assetLink(a)}<small>${completion(a)}% complete</small>${strip(a)}` },
  { key: 'product', label: 'Product / brand', sort: a => a.product.toLowerCase(), cell: a => `<b>${esc(a.product)}</b>` },
  { key: 'type', label: 'Asset type', sort: a => a.type, cell: a => esc(a.type) },
  { key: 'area', label: 'Therapy area', sort: a => a.area, cell: a => esc(a.area) },
  { key: 'initTeam', label: 'Initiating team', sort: a => a.initiatingTeam, cell: a => esc(a.initiatingTeam) },
  { key: 'person', label: 'Assigned person', sort: a => a.assignedPerson, cell: a => esc(a.assignedPerson) },
  { key: 'stage', label: 'Current stage', sort: a => a.current, cell: a => esc(stageLabel(a)) },
  { key: 'status', label: 'Status', sort: a => ['overdue', 'awaiting', 'progress', 'pending', 'published'].indexOf(assetStatus(a)), cell: a => badge(assetStatus(a)) },
  { key: 'due', label: 'Stage deadline', sort: a => isPublished(a) ? '9' + a.completed : currentStage(a).planned, cell: a => isPublished(a) ? '–' : fmtFull(currentStage(a).planned) },
  { key: 'days', label: 'Days remaining / delayed', sort: a => isPublished(a) ? 9999 : daysToDeadline(a), cell: daysLabel },
  { key: 'resp', label: 'Responsible team', sort: a => isPublished(a) ? 'zz' : currentStage(a).team, cell: a => isPublished(a) ? '–' : `<b>${esc(currentStage(a).team)}</b><small>${esc(currentStage(a).owner)}</small>` },
  { key: 'next', label: 'Next action', sort: nextActionOf, cell: a => esc(nextActionOf(a)) },
  { key: 'start', label: 'Initiated', sort: a => a.initiated, cell: a => fmtFull(a.initiated) },
  { key: 'planned', label: 'Planned completion', sort: a => a.committed, cell: a => `${fmtFull(a.committed)}${!isPublished(a) && slippage(a) ? `<small class="red">Forecast ${fmt(forecast(a))}</small>` : ''}` },
  { key: 'actual', label: 'Actual completion', sort: a => a.completed || '9999', cell: a => fmtFull(a.completed) }
];

function filteredAssets() {
  const f = filters, t = today(), q = f.q.trim().toLowerCase();
  const list = state.assets.filter(a => {
    const s = currentStage(a), st = assetStatus(a), pub = isPublished(a);
    if (q && ![a.id, a.product, a.type, a.area, a.assignedPerson, a.initiatingTeam, pub ? '' : s.owner, pub ? '' : s.team, stageLabel(a)].join(' ').toLowerCase().includes(q)) return false;
    if (f.product && a.product !== f.product) return false;
    if (f.type && a.type !== f.type) return false;
    if (f.stage !== '' && a.current !== Number(f.stage)) return false;
    if (f.team && (pub || s.team !== f.team)) return false;
    if (f.status === 'open' ? pub : f.status === 'review' ? !inReview(a) : f.status && st !== f.status) return false;
    if (f.due) {
      if (pub) return false;
      if (f.due === 'past' && s.planned >= t) return false;
      if (f.due === 'today' && s.planned !== t) return false;
      if ((f.due === '7' || f.due === '30') && (s.planned < t || dayGap(t, s.planned) > Number(f.due))) return false;
      if (f.due === 'range' && ((f.from && s.planned < f.from) || (f.to && s.planned > f.to))) return false;
    }
    return true;
  });
  const value = COLUMNS.find(c => c.key === sort.key).sort;
  return list.sort((a, b) => { const x = value(a), y = value(b); return (x < y ? -1 : x > y ? 1 : a.id.localeCompare(b.id)) * sort.dir; });
}

function viewTracker() {
  const select = (key, label, opts, all) => `<label>${label}<select data-filter="${key}"><option value="">${all}</option>${options(opts, filters[key])}</select></label>`;
  return pageHead('Asset tracker', 'Days are working days, counted against the deadline of the current stage.',
    `<button class="btn" data-act="csv">${icon('download')}Export CSV</button>${addButton()}`) + `
    <div class="toolbar">
      <label class="search">Search<input type="search" id="f-q" data-filter="q" value="${esc(filters.q)}" placeholder="Asset ID, product, person or team"></label>
      ${select('product', 'Product / brand', unique(state.assets.map(a => a.product)), 'All products')}
      ${select('type', 'Asset type', unique([...ASSET_TYPES, ...state.assets.map(a => a.type)]), 'All types')}
      ${select('stage', 'Current stage', [...STAGES.map((s, i) => [i, `${i + 1}. ${s.name}`]), [PUBLISHED, 'Published']], 'All stages')}
      ${select('team', 'Responsible team', TEAMS, 'All teams')}
      ${select('status', 'Status', [['open', 'All open'], ['overdue', 'Overdue'], ['awaiting', 'Awaiting review, on schedule'], ['review', 'Pending review, incl. overdue'], ['progress', 'In progress, on schedule'], ['pending', 'Not started'], ['published', 'Published']], 'All statuses')}
      ${select('due', 'Due date', [['past', 'Past due'], ['today', 'Due today'], ['7', 'Next 7 days'], ['30', 'Next 30 days'], ['range', 'Custom range']], 'Any date')}
      <label data-range ${filters.due === 'range' ? '' : 'hidden'}>From<input type="date" data-filter="from" value="${filters.from}"></label>
      <label data-range ${filters.due === 'range' ? '' : 'hidden'}>To<input type="date" data-filter="to" value="${filters.to}"></label>
      <button class="btn" data-act="overdue-only">Overdue only</button>
      <button class="btn" data-act="clear-filters">Clear filters</button>
    </div>
    <div class="result-row"><span id="result-count" aria-live="polite"></span><span>Scroll sideways for all columns</span></div>
    <div class="table-wrap tall" tabindex="0" role="region" aria-label="Asset table"><table class="tracker">
      <thead><tr>${COLUMNS.map(c => `<th scope="col" data-key="${c.key}"><button data-act="sort" data-key="${c.key}">${c.label}</button></th>`).join('')}<th scope="col">Actions</th></tr></thead>
      <tbody id="rows"></tbody></table></div>`;
}
/** Only the rows are redrawn while someone types, so the search box keeps focus. */
function renderRows() {
  const list = filteredAssets();
  $('#result-count').textContent = `Showing ${list.length} of ${plural(state.assets.length, 'asset')}`;
  $$('.tracker th[data-key]').forEach(th => th.dataset.key === sort.key ? th.setAttribute('aria-sort', sort.dir > 0 ? 'ascending' : 'descending') : th.removeAttribute('aria-sort'));
  $('#rows').innerHTML = list.map(a => `<tr>${COLUMNS.map(c => `<td${['due', 'start', 'actual', 'days', 'status'].includes(c.key) ? ' class="nowrap"' : c.key === 'next' ? ' style="min-width:300px"' : ''}>${c.cell(a)}</td>`).join('')}<td>${rowActions(a)}</td></tr>`).join('')
    || `<tr><td colspan="${COLUMNS.length + 1}">${emptyState('No assets match', 'Clear a filter or change the search.')}</td></tr>`;
}
function rowActions(a) {
  const id = esc(a.id), b = (act, ic, label) => `<button class="icon-btn" data-act="${act}" data-id="${id}" aria-label="${label} ${id}" data-tip="${label}">${icon(ic)}</button>`;
  return `<span class="row-actions">${isPublished(a) ? '' : `<button class="btn sm" data-act="complete" data-id="${id}">${a.current === LAST ? 'Publish' : 'Complete stage'}</button>${b('update', 'update', 'Update stage')}`}${b('edit', 'edit', 'Edit asset')}${b('delete', 'trash', 'Delete asset')}</span>`;
}

/* ---- 7.3 Timeline overview ---- */
let timeline = { mode: 'grid', scope: 'open', team: '' };

function viewTimeline() {
  let list = state.assets.filter(a => timeline.scope === 'all' || (timeline.scope === 'overdue' ? isOverdue(a) : !isPublished(a)));
  if (timeline.team) list = list.filter(a => !isPublished(a) && currentStage(a).team === timeline.team);
  list.sort((a, b) => isPublished(a) - isPublished(b) || currentStage(a).planned.localeCompare(currentStage(b).planned));
  const seg = (key, opts) => `<span class="segmented" role="group">${opts.map(([v, l]) => `<button data-act="timeline" data-key="${key}" data-value="${v}" aria-pressed="${timeline[key] === v}">${l}</button>`).join('')}</span>`;
  return pageHead('Timeline overview', 'Each asset against its eight stage deadlines. The most urgent assets are at the top.') + `
    <div class="toolbar">${seg('mode', [['grid', 'Stage grid'], ['gantt', 'Calendar']])}${seg('scope', [['open', 'Open'], ['overdue', 'Overdue only'], ['all', 'All']])}
      <label>Responsible team<select data-timeline-team><option value="">All teams</option>${options(TEAMS, timeline.team)}</select></label></div>
    ${legend()}
    ${!list.length ? `<div class="panel">${emptyState('No assets to show', 'Choose another view or team.')}</div>` : timeline.mode === 'grid' ? stageGrid(list) : gantt(list)}
    <section class="panel" style="margin-top:20px"><h2>Where the workflow gets stuck</h2><p class="panel-note">All assets, in working days. Total delay adds every day past a stage deadline, including repeat rounds.</p>${stageHealth()}</section>`;
}

function stageGrid(list) {
  return `<div class="table-wrap tall" tabindex="0" role="region" aria-label="Stage grid"><table class="stage-grid"><thead><tr><th scope="col">Asset</th><th scope="col">Publication</th>${STAGES.map((s, i) => `<th scope="col">${i + 1}. ${s.name}</th>`).join('')}</tr></thead><tbody>
    ${list.map(a => `<tr><td>${assetLink(a)}<small>${esc(a.product)}</small></td>
      <td class="small nowrap">Planned ${fmt(a.committed)}<br>${isPublished(a) ? 'Actual' : 'Forecast'} ${fmt(forecast(a))}<br>${slippage(a) ? `<span class="red">${plural(slippage(a), 'day')} behind</span>` : '<span class="green">On plan</span>'}</td>
      ${a.stages.map((s, i) => gridCell(a, s, i)).join('')}</tr>`).join('')}</tbody></table></div>`;
}
function gridCell(a, s, i) {
  const st = stageStatus(a, i), over = daysOver(s.planned, s.actual || today());
  const text = { done: 'On time', late: `${over} d late`, overdue: `${over} d overdue`, awaiting: 'Awaiting', progress: 'In progress', pending: 'Not started' }[st];
  const line = s.actual ? `Done ${fmt(s.actual)}` : `Due ${fmt(s.planned)}`;
  const tip = `${STAGES[i].name}: ${STATUS[st][0]}\n${s.team} (${s.owner})\nPlanned ${fmtFull(s.planned)}${s.actual ? `\nActual ${fmtFull(s.actual)}` : ''}${s.delayReason ? `\nReason: ${s.delayReason}` : ''}${s.runs.length ? `\nRound ${s.runs.length + 1}` : ''}`;
  return `<td><div class="cell s-${st}" data-tip="${esc(tip)}"><b>${icon(STATUS[st][1])}${text}</b>${line}${s.runs.length ? `<br>Round ${s.runs.length + 1}` : ''}</div></td>`;
}

function gantt(list) {
  const t = today();
  const start = list.reduce((m, a) => a.initiated < m ? a.initiated : m, t);
  const end = addDays(list.reduce((m, a) => laterOf(laterOf(m, forecast(a)), a.committed), t), 3);
  const span = dayGap(start, end), x = d => dayGap(start, d) / span * 100;
  // Weekly ticks for short ranges, monthly for long ones
  const ticks = [];
  if (span <= 110) { for (let d = start; d < end; d = addDays(d, 1)) if (toDate(d).getUTCDay() === 1) ticks.push([d, fmt(d)]); }
  else for (let d = start; d < end; d = addDays(d, 1)) if (d.endsWith('-01')) ticks.push([d, fmt(d, { day: undefined, year: '2-digit' })]);
  const step = Math.ceil(ticks.length / 13);
  const lines = ticks.filter((_, i) => i % step === 0);
  const bar = (from, to, st, i, tip, extra = '') => to <= from ? '' : `<span class="g-bar s-${st} ${extra}" style="left:${x(from)}%;width:${x(to) - x(from)}%" data-tip="${esc(tip)}">${dayGap(from, to) / span > .018 && !extra ? i + 1 : ''}</span>`;

  return `<div class="key" style="margin:0 0 10px"><span><i style="width:2px;height:14px;background:var(--ink);vertical-align:-2px"></i>Today</span><span><i style="width:5px;height:14px;background:var(--light-blue);outline:1px solid var(--blue);vertical-align:-2px"></i>Planned publication</span><span>Striped: time left before the deadline. Numbers are stages.</span></div>
  <div class="table-wrap tall" tabindex="0" role="region" aria-label="Calendar timeline"><div class="gantt">
    <div class="g-row g-head"><div class="g-label">Asset</div><div class="g-track">${lines.map(([d, l]) => `<span class="g-tick" style="left:${x(d)}%">${x(d) > 95 ? '' : l}</span>`).join('')}</div></div>
    ${list.map(a => {
      let cursor = null;
      const bars = a.stages.map((s, i) => {
        const st = stageStatus(a, i), tip = `${i + 1}. ${STAGES[i].name}: ${STATUS[st][0]}\n${s.team} (${s.owner})\nDeadline ${fmtFull(s.planned)}`;
        const old = s.runs.map(r => bar(r.start, r.end, r.end > r.planned ? 'late' : 'done', i, `${i + 1}. ${STAGES[i].name}, earlier round\n${fmt(r.start)} to ${fmt(r.end)}`)).join('');
        if (i < a.current) return old + bar(s.start, s.actual, st, i, tip);
        if (i === a.current) {
          cursor = laterOf(s.planned, t);
          const now = s.start < t ? t : s.start;
          return old + bar(s.start, now, st, i, tip) + bar(now, s.planned, st === 'pending' ? 'pending' : st, i, tip, 'left');
        }
        const from = cursor; cursor = laterOf(s.planned, addWorkingDays(cursor, s.days));
        return old + bar(from, cursor, 'pending', i, `${tip}\nForecast ${fmt(from)} to ${fmt(cursor)}`);
      }).join('');
      return `<div class="g-row"><div class="g-label">${assetLink(a)} ${isPublished(a) ? '' : `<span class="small">${daysLabel(a)}</span>`}<small>${esc(a.product)}</small></div><div class="g-track">${lines.map(([d]) => `<span class="g-tick" style="left:${x(d)}%"></span>`).join('')}${bars}<span class="g-today" style="left:${x(t)}%"></span><span class="g-commit" style="left:${x(a.committed)}%" data-tip="Planned publication ${fmtFull(a.committed)}"></span></div></div>`;
    }).join('')}</div></div>`;
}

function stageHealth() {
  const rows = STAGES.map((st, i) => {
    const done = state.assets.filter(a => a.current > i), open = state.assets.filter(a => a.current === i);
    return { i, st, std: state.settings.stages[i].days, avg: average(done.map(a => stageElapsed(a, i))), n: done.length,
      ok: done.filter(a => stageDelay(a, i) === 0).length, open: open.length, over: open.filter(isOverdue).length,
      delay: state.assets.reduce((t, a) => t + (a.current >= i || a.stages[i].runs.length ? stageDelay(a, i) : 0), 0) };
  });
  const worst = Math.max(...rows.map(r => r.delay));
  return `<div class="table-wrap"><table><thead><tr><th scope="col">Stage</th><th scope="col">Default team</th><th scope="col">Standard</th><th scope="col">Average taken</th><th scope="col">On time</th><th scope="col">Open now</th><th scope="col">Overdue now</th><th scope="col">Total delay</th></tr></thead><tbody class="num">
    ${rows.map(r => `<tr><td><b>${r.i + 1}. ${r.st.name}</b></td><td>${esc(state.settings.stages[r.i].team)}</td><td>${r.std} d</td><td>${r.n ? round1(r.avg) + ' d' : '–'}</td><td>${r.n ? Math.round(r.ok / r.n * 100) + '%' : '–'}</td><td>${r.open}</td><td>${r.over ? `<span class="red">${r.over}</span>` : 0}</td><td>${r.delay && r.delay === worst ? `<span class="red">${r.delay} d, longest</span>` : r.delay + ' d'}</td></tr>`).join('')}</tbody></table></div>`;
}

/* ---- 7.4 Action required ---- */
let actionTab = 'all';
function viewActions() {
  const byDue = (a, b) => currentStage(a).planned.localeCompare(currentStage(b).planned);
  const open = state.assets.filter(a => !isPublished(a)).sort(byDue);
  const groups = [
    ['overdue', 'Overdue, immediate attention', open.filter(isOverdue)],
    ...TEAMS.map(t => [t, `Pending with ${t}`, open.filter(a => currentStage(a).team === t)]),
    ['approval', 'Awaiting final approval', open.filter(a => a.current === FINAL_REVIEW)]
  ];
  const tabs = [['all', 'All by team', open], ...groups];
  const shown = actionTab === 'all' ? groups.slice(1, 5).filter(g => g[2].length) : groups.filter(g => g[0] === actionTab);
  return pageHead('Action required', 'Who has to act next, on what, and by when. Delay reasons and follow-up dates are saved as you set them.') + `
    <div class="actions" role="group" aria-label="Show" style="margin-bottom:20px">${tabs.map(([k, l, list]) => `<button class="btn${actionTab === k ? ' primary' : k === 'overdue' && list.length ? ' danger' : ''}" data-act="action-tab" data-tab="${k}" aria-pressed="${actionTab === k}">${k === 'overdue' ? 'Overdue' : TEAMS.includes(k) ? k : l} (${list.length})</button>`).join('')}</div>
    <div class="stack">${shown.map(([, title, list]) => `<section class="panel"><h2>${esc(title)}</h2>${list.length ? actionTable(list) : emptyState('Nothing pending', 'No asset is waiting here.')}</section>`).join('') || `<div class="panel">${emptyState('Nothing pending', 'Every asset is published.')}</div>`}</div>`;
}
function actionTable(list) {
  return `<div class="table-wrap"><table class="action-table" style="min-width:1080px"><thead><tr><th scope="col">Asset</th><th scope="col">Responsible</th><th scope="col">Next action</th><th scope="col">Deadline</th><th scope="col">Delay reason</th><th scope="col">Next follow-up</th><th scope="col">Actions</th></tr></thead><tbody>
    ${list.map(a => {
      const s = currentStage(a), id = esc(a.id), late = isOverdue(a);
      return `<tr><td style="min-width:170px">${assetLink(a)}<small>${esc(a.product)}</small></td><td><b>${esc(s.team)}</b><small>${esc(s.owner)}</small></td>
        <td style="min-width:180px">${esc(nextActionOf(a))}<small>Stage ${a.current + 1}, ${STAGES[a.current].name}</small></td>
        <td class="nowrap"><b>${fmtFull(s.planned)}</b><small>${daysLabel(a)}</small></td>
        <td>${late || s.delayReason ? `<select data-inline="delayReason" data-id="${id}" aria-label="Delay reason for ${id}"><option value="">Select a reason</option>${options(unique([...DELAY_REASONS, s.delayReason]), s.delayReason)}</select>` : '<span class="muted">Not delayed</span>'}</td>
        <td><input type="date" data-inline="followUp" data-id="${id}" value="${s.followUp}" aria-label="Next follow-up for ${id}">${s.followUp && s.followUp < today() ? '<small class="red">Follow-up missed</small>' : ''}</td>
        <td><span class="row-actions"><button class="btn sm" data-act="complete" data-id="${id}">${a.current === LAST ? 'Publish' : 'Complete'}</button><button class="btn sm" data-act="comment" data-id="${id}">Comment</button></span></td></tr>`;
    }).join('')}</tbody></table></div>`;
}

/* ---- 7.5 Published assets ---- */
function viewPublished() {
  const list = state.assets.filter(isPublished).sort((a, b) => b.completed.localeCompare(a.completed));
  const ok = list.filter(publishedOnTime).length;
  return pageHead('Published assets', list.length ? `${plural(list.length, 'asset')} published, ${ok} on or before the planned date. Average turnaround is ${round1(average(list.map(turnaround)))} working days.` : '',
    `<button class="btn" data-act="csv-published">${icon('download')}Export CSV</button>`) +
    (list.length ? `<div class="table-wrap"><table style="min-width:980px"><thead><tr>${['Asset ID', 'Product / brand', 'Asset type', 'Therapy area', 'Initiated', 'Planned', 'Published', 'Turnaround', 'Result', 'Approved by'].map(h => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>
    ${list.map(a => `<tr><td>${assetLink(a)}</td><td><b>${esc(a.product)}</b></td><td>${esc(a.type)}</td><td>${esc(a.area)}</td><td class="nowrap">${fmtFull(a.initiated)}</td><td class="nowrap">${fmtFull(a.committed)}</td><td class="nowrap">${fmtFull(a.completed)}</td><td class="nowrap">${plural(turnaround(a), 'day')}</td><td>${publishedOnTime(a) ? badge('done', 'On time') : badge('late', `${daysOver(a.committed, a.completed)} d late`)}</td><td>${esc(a.approval?.by || '–')}</td></tr>`).join('')}</tbody></table></div>`
      : `<div class="panel">${emptyState('Nothing published yet', 'Assets appear here once stage 8 is complete.')}</div>`);
}

/* ---- 7.6 Asset detail ---- */
function viewAsset(id) {
  const a = getAsset(id);
  if (!a) return pageHead('Asset not found') + `<div class="panel">${emptyState('This asset does not exist', 'It may have been deleted. <a href="#/tracker">Open the asset tracker</a>')}</div>`;
  const aid = esc(a.id), pub = isPublished(a), s = currentStage(a), next = a.stages[a.current + 1];
  const btn = (act, label, cls = '') => `<button class="btn ${cls}" data-act="${act}" data-id="${aid}">${label}</button>`;
  const fact = (k, v) => `<div><dt>${k}</dt><dd>${v}</dd></div>`;
  const stageComments = i => a.feedback.filter(f => f.stage === i);

  return `<a class="back" href="#/tracker">← Asset tracker</a>` +
    pageHead(esc(a.product), `${aid}, ${esc(a.type)}, ${esc(a.area)} &nbsp; ${badge(assetStatus(a))}`, btn('edit', 'Edit asset') + btn('delete', 'Delete', 'danger')) + `

    <section class="bracket pending-now" aria-label="Current pending action">
      ${pub ? `<div><p class="muted">Published</p><p class="who">${fmtFull(a.completed)}</p><p>${daysLabel(a)}</p></div>
        <dl class="facts">${fact('Planned completion', fmtFull(a.committed))}${fact('Total turnaround', plural(turnaround(a), 'working day'))}${fact('Final approval', a.approval ? `${esc(a.approval.by)}, ${fmtFull(a.approval.date)}` : '–')}</dl>
        <div class="actions">${btn('return', 'Reopen for changes')}${btn('comment', 'Add comment or feedback')}</div>`
      : `<div><p class="muted">Pending with</p><p class="who">${esc(s.team)}</p><p><b>${esc(s.owner)}</b></p><p style="margin-top:8px">${esc(nextActionOf(a))}</p></div>
        <dl class="facts">
          ${fact('Stage deadline', `${fmtFull(s.planned)}<br>${daysLabel(a)}`)}
          ${fact('Time elapsed in stage', `${stageElapsed(a, a.current)} of ${plural(s.days, 'day')}`)}
          ${fact('Next in line', next ? `${esc(next.team)} (${esc(next.owner)})` : 'None, last stage')}
          ${fact('Delay reason', s.delayReason ? esc(s.delayReason) : isOverdue(a) ? '<span class="red">Not recorded</span>' : 'Not delayed')}
          ${fact('Next follow-up', s.followUp ? `${fmtFull(s.followUp)}${s.followUp < today() ? ' <span class="red">missed</span>' : ''}` : 'Not set')}
          ${fact('Publication', `Planned ${fmt(a.committed)}<br>${slippage(a) ? `<span class="red">Forecast ${fmt(forecast(a))}, ${plural(slippage(a), 'day')} behind</span>` : `<span class="green">Forecast ${fmt(forecast(a))}, on plan</span>`}`)}
        </dl>
        <div class="actions">${btn('complete', a.current === LAST ? 'Publish asset' : a.current === FINAL_REVIEW ? 'Approve and complete stage' : 'Mark stage completed', 'primary')}${btn('update', 'Update stage')}${btn('comment', 'Add comment or feedback')}${a.current > 0 ? btn('return', a.current === FINAL_REVIEW ? 'Request design changes' : 'Return to earlier stage') : ''}</div>`}
    </section>

    <section class="panel"><h2>Workflow progress</h2>
      <ol class="steps">${a.stages.map((st, i) => { const k = stageStatus(a, i); return `<li class="s-${k}${i <= a.current ? ' reached' : ''}${i === a.current ? ' now' : ''}"${i === a.current ? ' aria-current="step"' : ''}><span class="dot">${i < a.current ? icon('check') : i + 1}</span><b>${STAGES[i].name}</b><span class="st">${STATUS[k][0]}</span><span class="muted">${st.actual ? fmt(st.actual) : 'Due ' + fmt(st.planned)}</span></li>`; }).join('')}</ol>
    </section>

    <div class="grid">
      <section class="panel c12"><h2>Stage timeline and ownership</h2><p class="panel-note">Elapsed and delay are in working days.</p>
        <div class="table-wrap"><table style="min-width:1120px"><thead><tr>${['Stage', 'Responsible', 'Started', 'Planned', 'Actual', 'Elapsed', 'Delay', 'Status', 'Next action', 'Latest comment'].map(h => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>
        ${a.stages.map((st, i) => { const c = stageComments(i), d = stageDelay(a, i); return `<tr><td><b>${i + 1}. ${STAGES[i].name}</b>${st.runs.map((r, n) => `<small>Round ${n + 1}: ${fmt(r.start)} to ${fmt(r.end)}${r.returned ? ', sent back' : ''}</small>`).join('')}</td>
          <td>${esc(st.team)}<small>${esc(st.owner)}</small></td><td class="nowrap">${fmt(st.start)}</td><td class="nowrap">${fmt(st.planned)}</td><td class="nowrap">${fmt(st.actual)}</td>
          <td class="nowrap">${st.start ? `${stageElapsed(a, i)} of ${st.days} d` : `– of ${st.days} d`}</td><td class="nowrap">${d ? `<span class="red">${d} d</span>` : st.start ? '0 d' : '–'}</td><td>${badge(stageStatus(a, i))}${st.delayReason ? `<small>${esc(st.delayReason)}</small>` : ''}</td>
          <td style="min-width:180px">${i < a.current ? 'Done' : esc(st.nextAction || STAGES[i].next)}</td><td style="min-width:180px">${c.length ? `${esc(c[c.length - 1].text)}<small>${esc(c[c.length - 1].by)}${c.length > 1 ? `, ${c.length} entries` : ''}</small>` : '–'}</td></tr>`; }).join('')}</tbody></table></div>
      </section>
      <section class="panel c4"><h2>Asset information</h2>
        <p><b>${completion(a)}% complete</b>, ${Math.min(a.current, 8)} of 8 stages</p><div class="meter"><i style="width:${completion(a)}%"></i></div>
        <dl class="facts" style="margin-top:16px">${fact('Asset ID', aid)}${fact('Asset type', esc(a.type))}${fact('Therapy area', esc(a.area))}${fact('Initiating team', esc(a.initiatingTeam))}${fact('Assigned person', esc(a.assignedPerson))}${fact('Initiated', fmtFull(a.initiated))}${fact('Planned completion', fmtFull(a.committed))}${fact('Actual completion', fmtFull(a.completed))}${fact(pub ? 'Total turnaround' : 'Open for', plural(turnaround(a), 'working day'))}${fact('Final approval', a.approval ? esc(a.approval.by) : 'Not given')}</dl>
      </section>
      <section class="panel c8"><h2>Feedback and revision history</h2>
        ${a.feedback.length ? `<ul class="feed scroll" tabindex="0">${[...a.feedback].reverse().map(f => `<li><header><b>${esc(f.by)}</b><span class="tag${f.kind === 'Revision request' ? ' revision' : ''}">${esc(f.kind)}</span><span>${esc(STAGES[f.stage]?.name)}, ${fmtStamp(f.ts)}</span></header><p>${esc(f.text)}</p></li>`).join('')}</ul>` : emptyState('No comments yet', 'Add a comment or feedback to start the record.')}
      </section>
      <section class="panel c12"><h2>Activity log</h2><ul class="feed scroll" tabindex="0">${[...a.log].reverse().map(l => `<li><header><b>${esc(l.by)}</b><span>${fmtStamp(l.ts)}</span></header><p>${esc(l.text)}</p></li>`).join('')}</ul></section>
    </div>`;
}

/* ---- 7.7 Settings ---- */
function viewSettings() {
  const s = state.settings, off = isAdmin() ? '' : 'disabled';
  return pageHead('Settings', isAdmin() ? '' : 'You are signed in as a team member. Switch your role to Administrator in the user profile to change settings.') + `
    <div class="stack">
    <form class="panel" id="settings-form"><h2>Standard stage timeline</h2><p class="panel-note">Applies to new assets. Open assets keep their dates unless you tick the box below.</p>
      <div class="form-error" role="alert"></div>
      <div class="table-wrap"><table style="min-width:800px"><thead><tr><th scope="col">Stage</th><th scope="col">Working days</th><th scope="col">Responsible team</th><th scope="col">Default owner</th><th scope="col">Shown while open as</th></tr></thead><tbody>
      ${s.stages.map((d, i) => `<tr><td><b>${i + 1}. ${STAGES[i].name}</b></td><td><input ${off} type="number" min="1" max="60" required name="days${i}" value="${d.days}" aria-label="Working days, ${STAGES[i].name}" style="width:80px"></td><td><select ${off} name="team${i}" aria-label="Team, ${STAGES[i].name}">${options(TEAMS, d.team)}</select></td><td><input ${off} required maxlength="60" name="owner${i}" value="${esc(d.owner)}" list="people" aria-label="Owner, ${STAGES[i].name}"></td><td><select ${off} name="type${i}" aria-label="Kind, ${STAGES[i].name}">${options([['work', 'In progress (blue)'], ['review', 'Awaiting review (amber)']], d.type)}</select></td></tr>`).join('')}</tbody></table></div>
      <p style="margin:12px 0"><b>Total: <span id="total-days">${s.stages.reduce((n, d) => n + d.days, 0)}</span> working days</b></p>
      <h3>Working week</h3>
      <div class="days-row" style="margin:8px 0 18px">${WEEKDAYS.map((d, i) => `<label class="check"><input ${off} type="checkbox" name="wd${i}" ${s.workingDays.includes(i) ? 'checked' : ''}>${d}</label>`).join('')}</div>
      <h3>When a stage finishes late</h3>
      <div style="display:grid;gap:8px;margin:8px 0 18px">
        <label class="check"><input ${off} type="radio" name="lateMode" value="shift" ${s.lateMode === 'shift' ? 'checked' : ''}><span>Move later stage deadlines so every team keeps its full working days. The planned publication date stays as promised and the slippage is shown.</span></label>
        <label class="check"><input ${off} type="radio" name="lateMode" value="hold" ${s.lateMode === 'hold' ? 'checked' : ''}><span>Keep all original deadlines. The next team has to recover the lost time.</span></label></div>
      <label class="check"><input ${off} type="checkbox" name="applyOpen"><span>Also re-plan stages that have not started on open assets</span></label>
      <datalist id="people">${options(people())}</datalist>
      <div class="actions" style="margin-top:18px"><button class="btn primary" ${off}>Save settings</button></div>
    </form>
    <section class="panel"><h2>Holidays</h2><p class="panel-note">These days are skipped when deadlines and delays are counted.</p>
      <form id="holiday-form" class="actions"><input ${off} type="date" name="date" required aria-label="Holiday date"><button class="btn" ${off}>Add holiday</button></form>
      <div class="chips">${[...s.holidays].sort().map(h => `<span class="chip">${fmtFull(h)}<button ${off} data-act="remove-holiday" data-date="${h}" aria-label="Remove ${fmtFull(h)}">×</button></span>`).join('') || '<span class="muted">No holidays set</span>'}</div></section>
    <section class="panel"><h2>Data</h2><p class="panel-note">Records are stored in this browser on this computer only. Use a backup file to move them to another browser or colleague.</p>
      <div class="actions"><button class="btn" data-act="backup">Download backup</button><button class="btn" data-act="restore" ${off}>Restore from backup</button><button class="btn danger" data-act="reset" ${off}>Reset sample data</button><input type="file" id="restore-file" accept=".json,application/json" hidden></div></section>
    ${state.deleted.length ? `<section class="panel"><h2>Deleted assets</h2><ul class="feed">${[...state.deleted].reverse().map(d => `<li><header><b>${esc(d.id)} ${esc(d.product)}</b><span>Deleted by ${esc(d.by)}, ${fmtStamp(d.ts)}</span></header></li>`).join('')}</ul></section>` : ''}
    </div>`;
}

/* 8 =============================================================== Dialogs */

/** Opens the shared dialog. onSubmit(formData) may throw an Error to show its message. */
function openDialog({ title, body, submit = 'Save changes', cls = 'primary', wide = false, onSubmit }) {
  const dlg = $('#dialog');
  dlg.className = wide ? 'wide' : '';
  dlg.innerHTML = `<form><div class="d-head"><h2 id="dialog-title">${title}</h2></div><div class="d-body"><div class="form-error" role="alert"></div>${body}</div>
    <div class="d-foot"><button type="button" class="btn" data-act="close-dialog">Cancel</button><button class="btn ${cls}">${submit}</button></div></form>`;
  $('form', dlg).addEventListener('submit', e => {
    e.preventDefault();
    const data = Object.fromEntries([...new FormData(e.target)].map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]));
    const before = JSON.stringify(state);
    try { onSubmit(data); } catch (err) {
      state = JSON.parse(before);     // a refused action leaves nothing half-changed
      const box = $('.form-error', dlg); box.textContent = err.message; box.scrollIntoView({ block: 'nearest' });
      return;
    }
    dlg.close(); save(); render(true);
  });
  dlg.showModal();
}
const field = (label, control, { full, hint } = {}) => `<label class="field${full ? ' full' : ''}"><span>${label}</span>${control}${hint ? `<small>${hint}</small>` : ''}</label>`;
const peopleList = () => `<datalist id="dlg-people">${options(people())}</datalist>`;
const need = (value, message) => { if (!value) throw new Error(message); return value; };

/* ---- Add / edit asset ---- */
function dialogAsset(id) {
  const a = id ? getAsset(id) : null, first = a ? Math.min(a.current, PUBLISHED) : 0;
  const init = a ? a.initiated : today();
  const defs = a ? a.stages : (p => state.settings.stages.map((d, i) => ({ ...d, planned: p[i] })))(buildPlan(init, state.settings.stages));
  const others = (list, v) => v && !list.includes(v) ? [...list, v] : list;
  const rows = defs.map((d, i) => i < first ? '' : `<tr data-plan="${i}"><td><b>${i + 1}. ${STAGES[i].name}</b></td><td><select name="team${i}" aria-label="Team">${options(TEAMS, d.team)}</select></td><td><input name="owner${i}" value="${esc(d.owner)}" list="dlg-people" maxlength="60" required aria-label="Owner"></td><td><input class="days" type="number" min="1" max="250" name="days${i}" value="${d.days}" required aria-label="Working days"></td><td><input type="date" name="planned${i}" value="${d.planned}" required aria-label="Planned date"></td></tr>`).join('');

  openDialog({
    title: a ? `Edit ${esc(a.id)}` : 'Add new asset', submit: a ? 'Save changes' : 'Add asset', wide: true,
    body: `<div class="fields">
      ${field('Product / brand name', `<input name="product" required maxlength="100" list="dlg-products" value="${esc(a?.product)}">`)}
      ${field('Asset type', `<select name="type">${options(others(ASSET_TYPES, a?.type), a?.type)}</select>`)}
      ${field('Indication / therapy area', `<input name="area" required maxlength="80" list="dlg-areas" value="${esc(a?.area)}">`)}
      ${field('Initiating team', `<select name="initiatingTeam">${options(others(TEAMS, a?.initiatingTeam), a?.initiatingTeam)}</select>`)}
      ${field('Assigned person', `<input name="assignedPerson" required maxlength="60" list="dlg-people" value="${esc(a?.assignedPerson)}">`, { hint: 'Accountable for the asset from start to publication' })}
      ${field('Date of initiation', `<input type="date" name="initiated" required value="${init}" ${a && a.current > 0 ? 'disabled' : ''}>`, { hint: a && a.current > 0 ? 'Fixed once stage 1 is complete' : '' })}
      ${a ? field('Planned completion date', `<input type="date" name="committed" required value="${a.committed}">`, { hint: 'The promised publication date, used for on-time results' }) + field('Reason for date changes', '<input name="reason" maxlength="200">', { hint: 'Needed only if a date changes' }) : ''}
      </div>
      ${rows ? `<div class="plan"><h3>${a ? 'Open stages' : 'Stage plan'}</h3><p class="muted small" style="margin-bottom:8px">Change the working days and the dates below follow. Dates can also be set directly.</p><div class="table-wrap"><table style="min-width:720px"><thead><tr><th scope="col">Stage</th><th scope="col">Responsible team</th><th scope="col">Owner</th><th scope="col">Working days</th><th scope="col">Planned date</th></tr></thead><tbody>${rows}</tbody></table></div></div>` : ''}
      ${peopleList()}<datalist id="dlg-products">${options(unique(state.assets.map(x => x.product)))}</datalist><datalist id="dlg-areas">${options(AREAS)}</datalist>`,
    onSubmit: d => {
      const a = id ? getAsset(id) : null;      // read again: a refused save reloads the state
      const initiated = d.initiated || init;
      ['product', 'area', 'assignedPerson'].forEach(k => need(d[k], 'Fill in the product, therapy area and assigned person.'));
      let prev = a && first <= LAST ? a.stages[first].start : initiated;
      if (first === 0) prev = initiated;
      const plan = defs.map((s, i) => {
        if (i < first) return s;
        const p = { ...s, team: d['team' + i], owner: need(d['owner' + i], `Name an owner for stage ${i + 1}.`), days: Number(d['days' + i]), planned: d['planned' + i] };
        if (!isDate(p.planned) || p.planned < prev) throw new Error(`Stage ${i + 1} ${STAGES[i].name} must be planned on or after ${fmtFull(prev)}.`);
        prev = p.planned;
        return p;
      });
      const info = { product: d.product, type: d.type, area: d.area, initiatingTeam: d.initiatingTeam, assignedPerson: d.assignedPerson };
      if (!a) {
        const made = createAsset({ ...info, initiated }, plan);
        toast(`${made.id} added`);
        location.hash = '#/asset/' + made.id;
        return;
      }
      // Edit
      const moved = plan.some((p, i) => i >= first && p.planned !== a.stages[i].planned) || d.committed !== a.committed || initiated !== a.initiated;
      if (moved) need(d.reason, 'A date has changed. Give the reason, so the history stays complete.');
      if (d.committed < a.initiated) throw new Error('The planned completion date cannot be before the initiation date.');
      const labels = { product: 'Product', type: 'Asset type', area: 'Therapy area', initiatingTeam: 'Initiating team', assignedPerson: 'Assigned person' };
      for (const k in labels) if (a[k] !== info[k]) { addLog(a, `${labels[k]} changed from ${a[k]} to ${info[k]}`); a[k] = info[k]; }
      if (initiated !== a.initiated) { addLog(a, `Date of initiation changed from ${fmtFull(a.initiated)} to ${fmtFull(initiated)}. Reason: ${d.reason}`); a.initiated = a.stages[0].start = initiated; }
      if (d.committed !== a.committed) { addLog(a, `Planned completion date changed from ${fmtFull(a.committed)} to ${fmtFull(d.committed)}. Reason: ${d.reason}`); a.committed = d.committed; }
      plan.forEach((p, i) => { if (i >= first) { updateStage(a, i, { team: p.team, owner: p.owner, planned: p.planned }, d.reason); a.stages[i].days = p.days; } });
      toast(`${a.id} saved`);
    }
  });
}
/** Keeps working days and planned dates in step inside the add / edit form. */
function syncPlan(input) {
  const form = input.form, rows = $$('[data-plan]', form);
  if (!rows.length || !/^(initiated|days\d|planned\d)$/.test(input.name)) return;
  const id = decodeURIComponent((form.dataset.id || ''));
  const a = getAsset(id), firstIdx = Number(rows[0].dataset.plan);
  let cursor = a && firstIdx > 0 ? a.stages[firstIdx].start : form.initiated.value;
  if (!isDate(cursor)) return;
  const changed = input.name === 'initiated' ? firstIdx : Number(input.name.slice(-1));
  rows.forEach(row => {
    const i = Number(row.dataset.plan), days = form['days' + i], planned = form['planned' + i];
    if (i === changed && input.name.startsWith('planned')) { if (isDate(planned.value)) days.value = Math.max(1, workingDaysBetween(cursor, planned.value)); }
    else if (i >= changed && Number(days.value) > 0) planned.value = addWorkingDays(cursor, Math.min(250, Math.floor(Number(days.value))));
    if (isDate(planned.value)) cursor = planned.value;
  });
}

/* ---- Complete the current stage / publish ---- */
function dialogComplete(id) {
  const a = getAsset(id), i = a.current, s = a.stages[i], next = a.stages[i + 1];
  if (s.start > today()) return toast(`Stage ${i + 1} starts on ${fmtFull(s.start)} and cannot be completed yet`);
  if (i === LAST && !a.approval) return toast('Final design approval is needed before publication');
  openDialog({
    title: i === LAST ? 'Publish asset' : `Complete stage ${i + 1}`, submit: i === LAST ? 'Publish asset' : i === FINAL_REVIEW ? 'Approve and complete' : 'Complete stage',
    body: `<p style="margin-bottom:14px"><b>${esc(a.product)}</b> (${esc(a.id)})<br>${STAGES[i].name}, ${esc(s.team)}. Deadline ${fmtFull(s.planned)}.</p>
      <div class="fields">
      ${field('Actual completion date', `<input type="date" name="date" required min="${s.start}" max="${today()}" value="${today()}">`)}
      ${field('Delay reason', `<select name="delayReason"><option value="">None</option>${options(unique([...DELAY_REASONS, s.delayReason]), s.delayReason)}</select>`, { hint: isOverdue(a) ? 'Required, this stage is past its deadline' : 'Required only if completed late' })}
      ${i === FINAL_REVIEW ? `<label class="check full"><input type="checkbox" name="approved"><span>The final design is approved in the Product Marketing WhatsApp Group</span></label>${field('Approved by', '<input name="approver" list="dlg-people" maxlength="60">', { full: true })}` : ''}
      ${i === LAST ? `<p class="notice full">Final design approved by ${esc(a.approval.by)} on ${fmtFull(a.approval.date)}.</p>` : ''}
      ${next ? field(`Hand over to ${esc(next.team)}`, `<input name="nextOwner" list="dlg-people" required maxlength="60" value="${esc(next.owner)}">`, { full: true, hint: `Owner of stage ${i + 2}, ${STAGES[i + 1].name}` }) : ''}
      ${field('Comment', '<textarea name="comment" maxlength="2000"></textarea>', { full: true, hint: 'Optional, added to the history' })}</div>${peopleList()}`,
    onSubmit: d => {
      if (i === FINAL_REVIEW && !d.approved) throw new Error('Confirm that the final design is approved. If changes are needed, use Request design changes instead.');
      const asset = getAsset(id);
      if (d.comment) addFeedback(asset, { kind: STAGES[i].type === 'review' ? 'Feedback' : 'Comment', stage: i, text: d.comment });
      completeStage(asset, { date: d.date, delayReason: d.delayReason, approver: d.approver, nextOwner: d.nextOwner });
      toast(isPublished(asset) ? `${asset.id} published` : `Stage ${i + 1} completed. Now with ${currentStage(asset).team}`);
    }
  });
}

/* ---- Update the current stage ---- */
function dialogUpdate(id) {
  const a = getAsset(id), i = a.current, s = a.stages[i];
  openDialog({
    title: `Update stage ${i + 1}`, submit: 'Save update',
    body: `<p style="margin-bottom:14px"><b>${esc(a.product)}</b> (${esc(a.id)}), ${STAGES[i].name}</p><div class="fields">
      ${field('Responsible team', `<select name="team">${options(TEAMS, s.team)}</select>`)}
      ${field('Assigned owner', `<input name="owner" required maxlength="60" list="dlg-people" value="${esc(s.owner)}">`)}
      ${field('Stage state', `<select name="awaiting">${options([['no', 'In progress'], ['yes', 'Awaiting feedback or approval']], isAwaiting(s) ? 'yes' : 'no')}</select>`)}
      ${field('Stage deadline', `<input type="date" name="planned" required min="${s.start}" value="${s.planned}">`)}
      ${field('Reason for new deadline', '<input name="reason" maxlength="200">', { full: true, hint: 'Needed only if the deadline changes. Later stages move out if required.' })}
      ${field('Next action', `<input name="nextAction" maxlength="200" value="${esc(nextActionOf(a))}">`, { full: true })}
      ${field('Delay reason', `<select name="delayReason"><option value="">None</option>${options(unique([...DELAY_REASONS, s.delayReason]), s.delayReason)}</select>`)}
      ${field('Next follow-up date', `<input type="date" name="followUp" value="${s.followUp}">`)}
      ${field('Comment', '<textarea name="comment" maxlength="2000"></textarea>', { full: true })}</div>${peopleList()}`,
    onSubmit: d => {
      const asset = getAsset(id), old = asset.stages[i].planned;
      if (d.planned !== old) need(d.reason, 'The deadline has changed. Give the reason.');
      if (d.planned < s.start) throw new Error(`The deadline cannot be before the stage started (${fmtFull(s.start)}).`);
      const n = updateStage(asset, i, { team: d.team, owner: need(d.owner, 'Name an owner.'), planned: d.planned, awaiting: d.awaiting === 'yes', nextAction: d.nextAction === STAGES[i].next ? '' : d.nextAction, delayReason: d.delayReason, followUp: d.followUp }, d.reason);
      if (d.planned > old && replanFrom(asset, i + 1, d.planned)) addLog(asset, 'Later stage deadlines moved out to follow the new date');
      if (d.comment) addFeedback(asset, { kind: 'Comment', stage: i, text: d.comment });
      toast(n || d.comment ? 'Stage updated' : 'Nothing changed');
    }
  });
}

/* ---- Return to an earlier stage ---- */
function dialogReturn(id) {
  const a = getAsset(id), pub = isPublished(a);
  const list = STAGES.slice(0, a.current).map((s, i) => [i, `${i + 1}. ${s.name}, ${a.stages[i].team}`]);
  openDialog({
    title: pub ? 'Reopen for changes' : a.current === FINAL_REVIEW ? 'Request design changes' : 'Return to earlier stage', submit: 'Return asset',
    body: `<p class="notice" style="margin-bottom:14px">The stages from there on are done again with new deadlines. Earlier dates stay in the history${a.approval ? ', and final approval has to be given again if the design is reopened' : ''}.</p><div class="fields">
      ${field('Return to', `<select name="to">${options(list, a.current >= FINAL_REVIEW ? DESIGN : a.current - 1)}</select>`, { full: true })}
      ${field('Changes needed', '<textarea name="reason" required maxlength="2000"></textarea>', { full: true })}</div>`,
    onSubmit: d => { const asset = getAsset(id); returnToStage(asset, Number(d.to), d.reason); toast(`Returned to ${currentStage(asset).team}`); }
  });
}

/* ---- Comment / feedback ---- */
function dialogComment(id) {
  const a = getAsset(id), cur = Math.min(a.current, LAST);
  openDialog({
    title: 'Add comment or feedback', submit: 'Add to history',
    body: `<div class="fields">${field('Kind', `<select name="kind">${options(['Comment', 'Feedback'], isAwaiting(a.stages[cur]) ? 'Feedback' : 'Comment')}</select>`)}
      ${field('Stage', `<select name="stage">${options(STAGES.slice(0, cur + 1).map((s, i) => [i, `${i + 1}. ${s.name}`]), cur)}</select>`)}
      ${field('Text', '<textarea name="text" required maxlength="2000"></textarea>', { full: true, hint: 'Entries cannot be edited or removed later' })}
      ${field('From', `<input name="by" required maxlength="60" list="dlg-people" value="${esc(state.settings.user.name)}">`)}
      ${pubFollowUp(a)}</div>${peopleList()}`,
    onSubmit: d => {
      const asset = getAsset(id);
      addFeedback(asset, { kind: d.kind, stage: Number(d.stage), text: need(d.text, 'Write the comment first.'), by: need(d.by, 'Name who this is from.') });
      addLog(asset, `${d.kind} added for stage ${Number(d.stage) + 1} ${STAGES[d.stage].name}${d.by !== state.settings.user.name ? ` on behalf of ${d.by}` : ''}`);
      if ('followUp' in d) updateStage(asset, asset.current, { followUp: d.followUp });
      toast(`${d.kind} added`);
    }
  });
}
const pubFollowUp = a => isPublished(a) ? '' : field('Next follow-up date', `<input type="date" name="followUp" value="${currentStage(a).followUp}">`);

/* ---- Delete, reset, profile ---- */
function dialogDelete(id) {
  const a = getAsset(id);
  if (!isAdmin()) return toast('Only an administrator can delete assets');
  openDialog({
    title: 'Delete asset', submit: 'Delete asset', cls: 'solid-danger',
    body: `<p>Delete <b>${esc(a.id)} ${esc(a.product)}</b>? Its timeline, feedback and activity log are removed as well. This cannot be undone.</p>`,
    onSubmit: () => {
      state.assets = state.assets.filter(x => x.id !== id);
      state.deleted.push({ id, product: a.product, by: state.settings.user.name, ts: nowStamp() });
      toast(`${id} deleted`);
      if (location.hash.startsWith('#/asset/')) location.hash = '#/tracker';
    }
  });
}
function dialogReset() {
  openDialog({
    title: 'Reset sample data', submit: 'Reset data', cls: 'solid-danger',
    body: `<p>All ${plural(state.assets.length, 'asset')} in this browser will be replaced by the sample records. Download a backup first if you need them.</p><label class="check" style="margin-top:14px"><input type="checkbox" name="settings"><span>Also restore the default settings</span></label>`,
    onSubmit: d => { resetToSample(d.settings ? null : state.settings); toast('Sample data restored'); }
  });
}
function dialogProfile() {
  const u = state.settings.user;
  openDialog({
    title: 'User profile', submit: 'Save profile',
    body: `<div class="fields">${field('Name', `<input name="name" required maxlength="60" value="${esc(u.name)}">`, { hint: 'Recorded in the activity log' })}
      ${field('Role', `<select name="role">${options(['Administrator', 'Team member'], u.role)}</select>`, { hint: 'Team members cannot change settings or delete' })}</div>
      <p class="muted small" style="margin-top:14px">This is a placeholder. The prototype has no login or password.</p>`,
    onSubmit: d => { state.settings.user = { name: need(d.name, 'Enter a name.'), role: d.role }; toast('Profile saved'); }
  });
}

/* ---- Files ---- */
function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function exportCSV(list) {
  const head = ['Asset ID', 'Product / Brand Name', 'Asset Type', 'Indication / Therapy Area', 'Initiating Team', 'Assigned Person', 'Current Stage', 'Date of Initiation', 'Planned Completion Date', 'Forecast Completion Date', 'Actual Completion Date', 'Current Status', 'Next Action', 'Responsible Team', 'Stage Owner', 'Stage Deadline', 'Days Remaining', 'Days Delayed', 'Delay Reason', 'Next Follow-up', 'Completion %', 'Turnaround (working days)',
    ...STAGES.flatMap((s, i) => ['Start', 'Planned', 'Actual', 'Delay (days)'].map(x => `S${i + 1} ${s.name} ${x}`))];
  const rows = list.map(a => {
    const pub = isPublished(a), s = currentStage(a), n = daysToDeadline(a);
    return [a.id, a.product, a.type, a.area, a.initiatingTeam, a.assignedPerson, stageLabel(a), a.initiated, a.committed, forecast(a), a.completed, STATUS[assetStatus(a)][0], nextActionOf(a), pub ? '' : s.team, pub ? '' : s.owner, pub ? '' : s.planned,
      pub || n < 0 ? '' : n, pub ? daysOver(a.committed, a.completed) : n < 0 ? -n : 0, s.delayReason, s.followUp, completion(a), turnaround(a),
      ...a.stages.flatMap((x, i) => [x.start, x.planned, x.actual, x.start ? stageDelay(a, i) : ''])];
  });
  // Text that starts like a formula gets a leading apostrophe, so Excel never runs it
  const cell = v => { let t = String(v ?? ''); if (typeof v === 'string' && /^[=+\-@\t\r]/.test(t)) t = "'" + t; return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  download(`biotek-asset-tracking-${today()}.csv`, '\ufeff' + [head, ...rows].map(r => r.map(cell).join(',')).join('\r\n'), 'text/csv;charset=utf-8');
  toast(`${plural(list.length, 'asset')} exported`);
}
async function restoreBackup(file) {
  let data = null;
  try { data = JSON.parse(await file.text()); } catch (err) { /* handled below */ }
  if (!validData(data)) return toast('That file is not a valid dashboard backup. Nothing was changed.');
  openDialog({
    title: 'Restore from backup', submit: 'Restore backup', cls: 'solid-danger',
    body: `<p>Replace the ${plural(state.assets.length, 'asset')} in this browser with ${plural(data.assets.length, 'asset')} from <b>${esc(file.name)}</b>?</p>`,
    onSubmit: () => { state = data; toast('Backup restored'); }
  });
}

/* 9 ======================================================= Events & router */

const VIEWS = { dashboard: viewDashboard, tracker: viewTracker, timeline: viewTimeline, actions: viewActions, published: viewPublished, settings: viewSettings };
let lastRoute = '', renderedDay = '';

function render(keepScroll) {
  const [, name = 'dashboard', id = ''] = location.hash.split('/');
  const view = $('#view'), y = window.scrollY, wrap = $('.table-wrap.tall'), pos = wrap && [wrap.scrollLeft, wrap.scrollTop];
  const same = lastRoute === location.hash;
  let key = ''; try { key = decodeURIComponent(id); } catch (err) { /* malformed link: shows "not found" */ }
  view.innerHTML = name === 'asset' ? viewAsset(key) : (VIEWS[name] || viewDashboard)();
  if (name === 'tracker') renderRows();

  const active = name === 'asset' ? 'tracker' : VIEWS[name] ? name : 'dashboard';
  $$('[data-nav]').forEach(n => n.dataset.nav === active ? n.setAttribute('aria-current', 'page') : n.removeAttribute('aria-current'));
  const late = state.assets.filter(isOverdue).length;
  $('#nav-overdue').innerHTML = late ? `${late}<span class="sr"> overdue</span>` : '';
  $('#today').textContent = fmt(today(), { weekday: 'long', year: 'numeric', month: 'long' });
  const u = state.settings.user;
  $('#profile').innerHTML = `<span class="avatar">${esc(u.name.split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase())}</span><span><b>${esc(u.name)}</b><small>${esc(u.role)}</small></span>`;

  if (keepScroll && same) { window.scrollTo(0, y); const w = $('.table-wrap.tall'); if (w && pos) w.scrollTo(...pos); }
  else if (!same) { window.scrollTo(0, 0); if (lastRoute) view.focus({ preventScroll: true }); }
  lastRoute = location.hash; renderedDay = today();
  $('#tip').hidden = true;
  setMenu(false);
}
function setMenu(open) {
  document.body.classList.toggle('menu-open', open);
  $('.menu-btn').setAttribute('aria-expanded', open);
}
function showTracker(patch) {
  filters = { ...NO_FILTERS, ...patch };
  if (location.hash === '#/tracker') render(); else location.hash = '#/tracker';
}

/* Buttons: <button data-act="name"> runs ACTIONS.name(button.dataset, button) */
const ACTIONS = {
  'toggle-menu': () => setMenu(!document.body.classList.contains('menu-open')),
  'close-dialog': () => $('#dialog').close(),
  add: () => { dialogAsset(); },
  edit: d => { dialogAsset(d.id); $('#dialog form').dataset.id = d.id; },
  delete: d => dialogDelete(d.id),
  complete: d => dialogComplete(d.id),
  update: d => dialogUpdate(d.id),
  return: d => dialogReturn(d.id),
  comment: d => dialogComment(d.id),
  profile: dialogProfile,
  reset: dialogReset,
  csv: () => exportCSV(filteredAssets()),
  'csv-published': () => exportCSV(state.assets.filter(isPublished)),
  kpi: d => d.status === 'published' ? (location.hash = '#/published') : showTracker({ status: d.status }),
  'stage-filter': d => showTracker({ stage: d.stage }),
  'team-overdue': d => showTracker({ team: d.team, status: 'overdue' }),
  'overdue-only': () => showTracker({ status: 'overdue' }),
  'clear-filters': () => showTracker({}),
  sort: d => { sort = { key: d.key, dir: sort.key === d.key ? -sort.dir : 1 }; renderRows(); },
  timeline: d => { timeline[d.key] = d.value; render(true); refocus(`[data-act="timeline"][data-value="${d.value}"]`); },
  'action-tab': d => { actionTab = d.tab; render(true); refocus(`[data-tab="${d.tab}"]`); },
  'remove-holiday': d => { state.settings.holidays = state.settings.holidays.filter(h => h !== d.date); save(); render(true); },
  backup: () => { download(`biotek-dashboard-backup-${today()}.json`, JSON.stringify(state, null, 1), 'application/json'); toast('Backup downloaded'); },
  restore: () => $('#restore-file').click()
};
const refocus = sel => $(sel)?.focus({ preventScroll: true });

document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (el && !el.disabled) ACTIONS[el.dataset.act]?.(el.dataset, el);
  else if (document.body.classList.contains('menu-open') && !e.target.closest('.sidebar')) setMenu(false);
});

document.addEventListener('input', e => {
  const t = e.target;
  if (t.dataset.filter) {
    filters[t.dataset.filter] = t.value;
    if (t.dataset.filter === 'due') $$('[data-range]').forEach(r => { r.hidden = t.value !== 'range'; });
    renderRows();
  } else if (t.closest('#settings-form') && t.name.startsWith('days')) {
    $('#total-days').textContent = STAGES.reduce((n, _, i) => n + (Number(t.form['days' + i].value) || 0), 0);
  }
});

document.addEventListener('change', e => {
  const t = e.target;
  if (t.closest('#dialog')) syncPlan(t);
  else if (t.matches('[data-timeline-team]')) { timeline.team = t.value; render(true); refocus('[data-timeline-team]'); }
  else if (t.dataset.inline) {
    const a = getAsset(t.dataset.id);
    updateStage(a, a.current, { [t.dataset.inline]: t.value });
    save(); render(true); toast('Saved');
    refocus(`[data-inline="${t.dataset.inline}"][data-id="${CSS.escape(t.dataset.id)}"]`);
  } else if (t.id === 'restore-file' && t.files[0]) { restoreBackup(t.files[0]); t.value = ''; }
});

document.addEventListener('submit', e => {
  if (e.target.id === 'holiday-form') {
    e.preventDefault();
    const d = e.target.date.value;
    if (isDate(d) && !state.settings.holidays.includes(d)) state.settings.holidays.push(d);
    save(); render(true);
  }
  if (e.target.id === 'settings-form') {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(e.target)), s = state.settings;
    const week = WEEKDAYS.map((_, i) => i).filter(i => d['wd' + i]);
    if (!week.length) { $('.form-error', e.target).textContent = 'Select at least one working day.'; return; }
    s.workingDays = week;
    s.lateMode = d.lateMode;
    s.stages = STAGES.map((_, i) => ({ days: Number(d['days' + i]), team: d['team' + i], owner: d['owner' + i].trim() || STAGES[i].owner, type: d['type' + i] }));
    if (d.applyOpen) state.assets.filter(a => !isPublished(a)).forEach(replanOpenAsset);
    save(); render(true); toast('Settings saved');
  }
});
/** Applies the new standards to stages that have not started. The promised date is untouched. */
function replanOpenAsset(a) {
  let cursor = laterOf(currentStage(a).planned, today());
  for (let i = a.current + 1; i <= LAST; i++) {
    const { days, team, owner, type } = state.settings.stages[i];
    cursor = addWorkingDays(cursor, days);
    Object.assign(a.stages[i], { days, team, owner, type, planned: cursor });
  }
  addLog(a, `Stages not yet started were re-planned to the new standard timeline. Publication stage now due ${fmtFull(a.stages[LAST].planned)}`);
}

/* Tooltips for anything with data-tip */
function showTip(el) {
  const tip = $('#tip');
  if (!el) { tip.hidden = true; return; }
  tip.textContent = el.dataset.tip; tip.hidden = false;
  const r = el.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
  tip.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + 'px';
  tip.style.top = (r.top - h - 8 > 0 ? r.top - h - 8 : r.bottom + 8) + 'px';
}
document.addEventListener('mouseover', e => showTip(e.target.closest('[data-tip]')));
document.addEventListener('focusin', e => showTip(e.target.closest('[data-tip]')));
document.addEventListener('keydown', e => { if (e.key === 'Escape') { showTip(null); setMenu(false); } });

window.addEventListener('hashchange', () => { if ($('#dialog').open) $('#dialog').close(); render(true); });
/* Another tab changed the data: show it here too */
window.addEventListener('storage', e => { if (e.key === STORAGE_KEY && e.newValue && !$('#dialog').open) { load(); render(true); } });
/* Page left open overnight: recalculate statuses for the new date */
document.addEventListener('visibilitychange', () => { if (!document.hidden && renderedDay !== today() && !$('#dialog').open) render(true); });

state.settings = defaultSettings();
load();
render();
