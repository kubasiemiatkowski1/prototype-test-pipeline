'use strict';

/**
 * Intake: a studio submits a prototype build, gameplay footage, a pitch and a
 * reference store link. Files go straight from the browser to storage (resumable
 * uploads); the form only sends paths. Submit then checks what actually landed,
 * because a closed tab can leave a half-finished upload behind.
 */

const path = require('path');
const cfgDefault = require('./config');
const { isValidProtoId } = require('./model');

const REQUIRED = ['id', 'name', 'pitch', 'coreLoop', 'genre', 'packageId', 'referenceStoreUrl'];
const SDK_CHECKLIST = ['attributionSdk', 'adEventsSdk', 'privacyPolicy'];

function validateIntake(fields) {
  const errors = {};
  for (const k of REQUIRED) if (!String(fields[k] || '').trim()) errors[k] = 'required';
  if (fields.id && !isValidProtoId(fields.id)) errors.id = 'must look like proto-name (lowercase, dashes)';
  if (fields.packageId && !/^[a-z][a-z0-9_]*(\.[a-z0-9_]+){2,}$/.test(fields.packageId)) errors.packageId = 'not a valid package id';
  if (fields.referenceStoreUrl) {
    try {
      const u = new URL(fields.referenceStoreUrl);
      if (u.protocol !== 'https:') errors.referenceStoreUrl = 'must be https';
    } catch {
      errors.referenceStoreUrl = 'not a URL';
    }
  }
  if (fields.pitch && fields.pitch.length > 500) errors.pitch = 'keep it under 500 characters';
  const missing = SDK_CHECKLIST.filter((k) => !(fields.checklist || {})[k]);
  if (missing.length) errors.checklist = `confirm first: ${missing.join(', ')}`;
  return { ok: Object.keys(errors).length === 0, errors };
}

function validateUpload(kind, { name, sizeMb }, cfg = cfgDefault) {
  const rule = cfg.uploads[kind];
  if (!rule) return `unknown upload kind ${kind}`;
  if (!rule.ext.includes(path.extname(name).toLowerCase())) return `${kind} must be ${rule.ext.join(' or ')}`;
  if (sizeMb > rule.maxMb) return `${kind} is over ${rule.maxMb} MB`;
  return null;
}

/** Called after the browser finishes uploading. Saves the prototype only if every required file is really there. */
async function submit({ db, storage, fields, now = new Date() }) {
  const v = validateIntake(fields);
  if (!v.ok) return { ok: false, errors: v.errors };
  if (await db.get(`protos/${fields.id}/state`)) return { ok: false, errors: { id: 'already exists' } };

  const landed = await storage.list(`protos/${fields.id}/intake/`);
  const kinds = new Set(landed.map((f) => f.kind));
  const missing = ['build', 'footage'].filter((k) => !kinds.has(k));
  if (missing.length) return { ok: false, errors: { uploads: `missing in storage: ${missing.join(', ')}` } };

  await db.set(`protos/${fields.id}/meta`, { ...fields, files: landed.map((f) => f.path), submittedAt: now.toISOString(), sourceVersion: 1 });
  await db.set(`protos/${fields.id}/state`, { status: 'intake', since: now.toISOString(), resumeStatus: null });
  await db.push(`protos/${fields.id}/audit`, { at: now.toISOString(), by: fields.submittedBy || 'studio', to: 'intake' });
  return { ok: true };
}

module.exports = { validateIntake, validateUpload, submit };
