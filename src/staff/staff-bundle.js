// Staff bundle (Dec 26, 2026): the two roles that ride with a
// staff role. When a person holds any role on the one staff list
// (config.roles.staff), the bundle keeps Doorman and CC Updater on
// them; when their last staff role goes, both come off in the same
// pass. The seniority role-change trigger calls this module through
// reconcileStaffBundle; this module owns no other door.
//
// Choice is respected: a staff holder who has Doorman or CC Updater
// removed by hand (by themselves or by the owner) has that removal
// recorded here, and the bundle never re-grants that role while
// they stay staff. The record lives in data/staff-bundle.json:
//   { version: 1, members: { userId: { removedRoles: {
//       doorman: { roleId, at }, ccUpdater: { roleId, at } },
//     updatedAt } } }
// Only people with a recorded removal have an entry. Leaving staff
// clears the entry, so a person who returns to staff later is
// granted both roles fresh, even one they had turned down before.
//
// The bundle roles are NOT in the seniority trigger's watched set:
// the trigger watches staff, Member, and Guest roles only, so the
// bundle's own grants and removals can never loop it. A separate
// observer on the same event records hand removals of the bundle
// roles while the person stays staff; it grants and removes
// nothing. A grant or removal that fails is reported to Bot Health
// (which pings nobody) and left unrecorded, so the next pass
// retries from the person's real roles.
const path = require('node:path');
const config = require('../config');
const store = require('../store');
const { alertHealth } = require('../bot-health');

const STATE_FILE = path.join(__dirname, '..', '..', 'data', 'staff-bundle.json');

function staffRoleIds() {
  const ids = (config.roles && config.roles.staff) || [];
  return [...new Set(ids.filter((id) => typeof id === 'string' && id))];
}

function bundleRoleCandidates() {
  return [
    { key: 'doorman', name: 'Doorman', roleId: (config.tickets && config.tickets.applyPingRoleId) || null },
    { key: 'ccUpdater', name: 'CC Updater', roleId: (config.ccChecklist && config.ccChecklist.ccUpdaterRoleId) || null },
  ];
}

// The bundle roles as they may be acted on: real ids, distinct,
// and never one of the staff roles themselves.
function bundleRoles() {
  const staff = new Set(staffRoleIds());
  const seen = new Set();
  return bundleRoleCandidates().filter((role) => {
    if (!role.roleId || typeof role.roleId !== 'string') return false;
    if (staff.has(role.roleId) || seen.has(role.roleId)) return false;
    seen.add(role.roleId);
    return true;
  });
}

function missingBundleRoles() {
  const valid = new Set(bundleRoles().map((r) => r.key));
  return bundleRoleCandidates().filter((r) => !valid.has(r.key));
}

function hasRole(member, roleId) {
  try {
    const cache = member && member.roles && member.roles.cache;
    if (!cache) return false;
    if (typeof cache.has === 'function') return cache.has(roleId);
    if (typeof cache.get === 'function') return !!cache.get(roleId);
    return false;
  } catch {
    return false;
  }
}

function hasStaffRole(member) {
  if (!member || !member.id) return false;
  return staffRoleIds().some((id) => hasRole(member, id));
}

function isBotMember(member) {
  return !!(member && member.user && member.user.bot);
}

function emptyState() {
  return { version: 1, members: {} };
}

function normalizeRecord(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const source = raw.removedRoles && typeof raw.removedRoles === 'object' && !Array.isArray(raw.removedRoles)
    ? raw.removedRoles
    : {};
  const removedRoles = {};
  for (const role of bundleRoleCandidates()) {
    const entry = source[role.key];
    if (!entry) continue;
    if (typeof entry === 'object') {
      removedRoles[role.key] = {
        roleId: typeof entry.roleId === 'string' && entry.roleId ? entry.roleId : role.roleId,
        at: Number.isFinite(entry.at) ? entry.at : null,
      };
    } else {
      removedRoles[role.key] = { roleId: role.roleId, at: null };
    }
  }
  return {
    removedRoles,
    updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : null,
  };
}

function normalizeState(raw) {
  const state = emptyState();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return state;
  const members = raw.members && typeof raw.members === 'object' && !Array.isArray(raw.members)
    ? raw.members
    : {};
  for (const [userId, record] of Object.entries(members)) {
    const normalized = normalizeRecord(record);
    if (normalized) state.members[String(userId)] = normalized;
  }
  return state;
}

function loadState() {
  try {
    return normalizeState(store.loadJsonPlain(STATE_FILE, () => null));
  } catch (e) {
    console.error('[staff-bundle] choice record read failed:', e.message);
    return emptyState();
  }
}

function saveState(state) {
  store.atomicWrite(STATE_FILE, state);
}

function getChoiceRecord(userId) {
  const record = loadState().members[String(userId)];
  return record ? JSON.parse(JSON.stringify(record)) : null;
}

function newSummary(userId) {
  return {
    userId: userId || null,
    granted: [],
    removed: [],
    declined: [],
    recorded: [],
    restored: [],
    failures: [],
    clearedRecord: false,
    changed: false,
  };
}

async function reportFailure(client, member, role, action, err) {
  const message = (err && err.message) || String(err || 'unknown error');
  console.error(`[staff-bundle] could not ${action} ${role.name} for ${member && member.id}: ${message}`);
  try {
    if (client && client.user) {
      await alertHealth(client, `staff-bundle:${member.id}:${role.key}:${action}`,
        `Staff bundle could not ${action} the ${role.name} role for <@${member.id}>. That role was left as it stood and nothing was recorded for it; the next staff pass tries again.`.slice(0, 500));
    }
  } catch { /* alerting must never reach the bundle */ }
  return { roleKey: role.key, roleId: role.roleId || null, action, error: message };
}

// Read-only view of what the bundle would do for a person, from
// their live roles and the standing choice record. Writes nothing.
function inspectStaffBundle(member, rawState) {
  const state = rawState === undefined ? loadState() : normalizeState(rawState);
  const record = (member && state.members[String(member.id)]) || null;
  const staff = hasStaffRole(member);
  const roles = {};
  const wouldGrant = [];
  const wouldRemove = [];
  for (const role of bundleRoles()) {
    const held = hasRole(member, role.roleId);
    const removedByChoice = !!(record && record.removedRoles[role.key]);
    roles[role.key] = { roleId: role.roleId, held, removedByChoice };
    if (staff && !held && !removedByChoice) wouldGrant.push(role.key);
    if (!staff && held) wouldRemove.push(role.key);
  }
  return { userId: member ? member.id : null, staff, record, roles, wouldGrant, wouldRemove };
}

// The observer: a hand removal (or hand return) of a bundle role
// while the person holds a staff role on both sides of the change
// is a choice, and the record follows it. Removals that land with
// the staff role already gone are the bundle's own exit work and
// record nothing. Grants and removes nothing itself.
function observeStaffBundleChange(oldMember, newMember, opts = {}) {
  const summary = newSummary(newMember && newMember.id);
  if (!oldMember || !newMember || !newMember.id || isBotMember(newMember)) return summary;
  if (!hasStaffRole(oldMember) || !hasStaffRole(newMember)) return summary;
  const now = typeof opts.now === 'number' ? opts.now : Date.now();
  const state = loadState();
  const existing = state.members[String(newMember.id)] || null;
  const record = existing ? JSON.parse(JSON.stringify(existing)) : { removedRoles: {}, updatedAt: null };
  let dirty = false;
  for (const role of bundleRoles()) {
    const was = hasRole(oldMember, role.roleId);
    const is = hasRole(newMember, role.roleId);
    if (was && !is && !record.removedRoles[role.key]) {
      record.removedRoles[role.key] = { roleId: role.roleId, at: now };
      summary.recorded.push(role.key);
      dirty = true;
    } else if (!was && is && record.removedRoles[role.key]) {
      delete record.removedRoles[role.key];
      summary.restored.push(role.key);
      dirty = true;
    }
  }
  if (!dirty) return summary;
  if (Object.keys(record.removedRoles).length) {
    record.updatedAt = now;
    state.members[String(newMember.id)] = record;
  } else {
    delete state.members[String(newMember.id)];
  }
  try {
    saveState(state);
    summary.changed = true;
  } catch (e) {
    console.error('[staff-bundle] choice record write failed:', e.message);
    summary.failures.push({ roleKey: null, roleId: null, action: 'save', error: e.message });
  }
  return summary;
}

// The reconcile: one person, from their live roles. Staff held:
// grant each missing bundle role with no recorded removal. Last
// staff role gone: remove both bundle roles and clear the record.
// A fresh staff landing (the old side held no staff role) clears
// any record left from a former staff period before granting.
async function reconcileStaffBundle(client, member, opts = {}) {
  const summary = newSummary(member && member.id);
  if (!member || !member.id || isBotMember(member)) return summary;
  const now = typeof opts.now === 'number' ? opts.now : Date.now();
  const roles = bundleRoles();
  for (const role of missingBundleRoles()) {
    summary.failures.push(await reportFailure(client, member, role, 'configure', new Error('bundle role id is missing, duplicated, or on the staff list')));
  }
  const oldMember = opts.oldMember || null;
  const wasStaff = oldMember ? hasStaffRole(oldMember) : null;
  const isStaff = hasStaffRole(member);
  const state = loadState();
  const existing = state.members[String(member.id)] || null;
  const record = existing ? JSON.parse(JSON.stringify(existing)) : { removedRoles: {}, updatedAt: null };
  let stateDirty = false;

  // A hand change riding in the same event as a watched change:
  // the same choice rules as the observer, applied before acting.
  if (oldMember && wasStaff && isStaff) {
    for (const role of roles) {
      const was = hasRole(oldMember, role.roleId);
      const is = hasRole(member, role.roleId);
      if (was && !is && !record.removedRoles[role.key]) {
        record.removedRoles[role.key] = { roleId: role.roleId, at: now };
        summary.recorded.push(role.key);
        stateDirty = true;
      } else if (!was && is && record.removedRoles[role.key]) {
        delete record.removedRoles[role.key];
        summary.restored.push(role.key);
        stateDirty = true;
      }
    }
  }

  // A fresh staff period starts clean: a record left from a former
  // period (its clear was missed while the bot was down) never
  // blocks the fresh grants.
  if (isStaff && wasStaff === false && existing) {
    if (Object.keys(record.removedRoles).length) summary.clearedRecord = true;
    record.removedRoles = {};
    stateDirty = true;
  }

  if (!isStaff) {
    for (const role of roles) {
      if (!hasRole(member, role.roleId)) continue;
      try {
        await member.roles.remove(role.roleId, 'Staff bundle: no staff role held');
        summary.removed.push(role.key);
      } catch (e) {
        summary.failures.push(await reportFailure(client, member, role, 'remove', e));
      }
    }
    if (!summary.failures.length && existing) {
      delete state.members[String(member.id)];
      summary.clearedRecord = true;
      stateDirty = true;
    }
  } else {
    for (const role of roles) {
      if (hasRole(member, role.roleId)) {
        if (record.removedRoles[role.key]) {
          delete record.removedRoles[role.key];
          summary.restored.push(role.key);
          stateDirty = true;
        }
        continue;
      }
      if (record.removedRoles[role.key]) {
        summary.declined.push(role.key);
        continue;
      }
      try {
        await member.roles.add(role.roleId, 'Staff bundle: staff role held');
        summary.granted.push(role.key);
      } catch (e) {
        summary.failures.push(await reportFailure(client, member, role, 'grant', e));
      }
    }
  }

  if (stateDirty) {
    if (isStaff) {
      if (Object.keys(record.removedRoles).length) {
        record.updatedAt = now;
        state.members[String(member.id)] = record;
      } else {
        delete state.members[String(member.id)];
      }
    }
    try {
      saveState(state);
      summary.changed = true;
    } catch (e) {
      console.error('[staff-bundle] choice record write failed:', e.message);
      summary.failures.push({ roleKey: null, roleId: null, action: 'save', error: e.message });
    }
  }
  return summary;
}

module.exports = {
  STATE_FILE,
  staffRoleIds,
  bundleRoles,
  hasStaffRole,
  hasRole,
  loadState,
  getChoiceRecord,
  inspectStaffBundle,
  observeStaffBundleChange,
  reconcileStaffBundle,
};
